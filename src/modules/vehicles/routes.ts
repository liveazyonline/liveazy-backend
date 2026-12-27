import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { AppError } from '../../lib/errors.js';
import { flatParams, flatItemParams } from '../../lib/schemas.js';
import { requireResident, residentOf } from '../../plugins/auth.js';
import { callerIn, type Caller } from '../households/members.js';
import {
  changeOwnerBody,
  newVehicleBody,
  vehicleSchema,
  vehiclesResponse,
} from './schemas.js';

// My vehicles: cars and bikes per flat, for the guard's plate check and the boom barrier. Each is
// owned by a member of the flat (removing the member removes their vehicles). Who may manage one:
// the flat's owner any; the tenant those of their household; anyone else only their own.
// Cars and bikes per flat; who may manage one is canManage below.
type Owner = { id: string; household: 'owner' | 'tenant' };

function canManage(caller: Caller, owner: Owner) {
  if (caller.role === 'owner') {
    return true;
  }
  if (caller.role === 'tenant') {
    return owner.household === 'tenant';
  }
  return owner.id === caller.memberId;
}

export const vehicleRoutes: FastifyPluginAsyncZod = app => {
  const { db } = app;

  const list = (flatId: string, id?: string) => {
    let query = db
      .selectFrom('vehicles as v')
      .innerJoin('memberships as o', 'o.id', 'v.ownerMemberId')
      .leftJoin('users as ou', 'ou.id', 'o.userId')
      .leftJoin('memberships as a', 'a.id', 'v.addedByMemberId')
      .leftJoin('users as au', 'au.id', 'a.userId')
      .where('v.archivedAt', 'is', null)
      .select(eb => [
        'v.id',
        'v.type',
        'v.number',
        'v.ownerMemberId',
        'v.addedByMemberId',
        eb.fn.coalesce('ou.name', 'o.name').as('ownerName'),
        eb.fn.coalesce('au.name', 'a.name').as('addedByName'),
      ])
      .where('v.flatId', '=', flatId);
    if (id) {
      query = query.where('v.id', '=', id);
    }
    return query.orderBy('v.createdAt').execute();
  };

  const one = async (flatId: string, id: string) => {
    const [row] = await list(flatId, id);
    if (!row) {
      throw new AppError('NOT_FOUND');
    }
    return toVehicle(row);
  };

  const toVehicle = (row: Awaited<ReturnType<typeof list>>[number]) => ({
    id: row.id,
    type: row.type,
    number: row.number,
    owner: { memberId: row.ownerMemberId, name: row.ownerName },
    addedBy:
      row.addedByMemberId && row.addedByName
        ? { memberId: row.addedByMemberId, name: row.addedByName }
        : null,
  });

  const memberOfFlat = async (flatId: string, memberId: string) => {
    const owner = await db
      .selectFrom('memberships')
      .select(['id', 'household'])
      .where('id', '=', memberId)
      .where('flatId', '=', flatId)
      .where('archivedAt', 'is', null)
      .executeTakeFirst();
    if (!owner) {
      throw new AppError('NOT_A_MEMBER');
    }
    return owner;
  };

  // The flat's vehicle, read alongside the access check, if the caller may manage it.
  const vehicleFor = async (
    userId: string,
    flatId: string,
    vehicleId: string,
  ) => {
    const [caller, vehicle] = await Promise.all([
      callerIn(db, userId, flatId),
      db
        .selectFrom('vehicles as v')
        .innerJoin('memberships as o', 'o.id', 'v.ownerMemberId')
        .select(['v.id', 'v.flatId', 'o.id as ownerId', 'o.household'])
        .where('v.id', '=', vehicleId)
        .where('v.flatId', '=', flatId)
        .where('v.archivedAt', 'is', null)
        .executeTakeFirst(),
    ]);
    if (!vehicle) {
      throw new AppError('NOT_FOUND');
    }
    if (
      !canManage(caller, { id: vehicle.ownerId, household: vehicle.household })
    ) {
      throw new AppError('NOT_ALLOWED');
    }
    return { vehicle, caller };
  };

  app.get(
    '/flats/:flatId/vehicles',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        response: { 200: vehiclesResponse },
      },
    },
    async request => {
      const [, rows] = await Promise.all([
        callerIn(db, residentOf(request).id, request.params.flatId),
        list(request.params.flatId),
      ]);
      return { vehicles: rows.map(toVehicle) };
    },
  );

  app.post(
    '/flats/:flatId/vehicles',
    {
      onRequest: requireResident,
      schema: {
        params: flatParams,
        body: newVehicleBody,
        response: { 200: vehicleSchema, 201: vehicleSchema },
      },
    },
    async (request, reply) => {
      const { flatId } = request.params;
      const caller = await callerIn(db, residentOf(request).id, flatId);
      const owner = await memberOfFlat(
        flatId,
        request.body.ownerMemberId ?? caller.memberId,
      );
      if (!canManage(caller, owner)) {
        throw new AppError('NOT_ALLOWED');
      }
      const created = await db
        .insertInto('vehicles')
        .values({
          societyId: caller.societyId,
          flatId,
          ownerMemberId: owner.id,
          addedByMemberId: caller.memberId,
          type: request.body.type,
          number: request.body.number,
        })
        .onConflict(oc =>
          oc
            .columns(['societyId', 'number'])
            .where('archivedAt', 'is', null)
            .doNothing(),
        )
        .returning('id')
        .executeTakeFirst();
      if (!created) {
        // A double tap: the same plate, flat and owner is already there, so return it.
        const existing = await db
          .selectFrom('vehicles')
          .select('id')
          .where('societyId', '=', caller.societyId)
          .where('number', '=', request.body.number)
          .where('archivedAt', 'is', null)
          .where('flatId', '=', flatId)
          .where('ownerMemberId', '=', owner.id)
          .executeTakeFirst();
        if (!existing) {
          throw new AppError('ALREADY_REGISTERED');
        }
        return reply.status(200).send(await one(flatId, existing.id));
      }
      return reply.status(201).send(await one(flatId, created.id));
    },
  );

  app.patch(
    '/flats/:flatId/vehicles/:id',
    {
      onRequest: requireResident,
      schema: {
        params: flatItemParams,
        body: changeOwnerBody,
        response: { 200: vehicleSchema },
      },
    },
    async request => {
      const { vehicle, caller } = await vehicleFor(
        residentOf(request).id,
        request.params.flatId,
        request.params.id,
      );
      const owner = await memberOfFlat(
        vehicle.flatId,
        request.body.ownerMemberId,
      );
      if (!canManage(caller, owner)) {
        throw new AppError('NOT_ALLOWED');
      }
      await db
        .updateTable('vehicles')
        .set({ ownerMemberId: owner.id })
        .where('id', '=', vehicle.id)
        .execute();
      return one(vehicle.flatId, vehicle.id);
    },
  );

  app.delete(
    '/flats/:flatId/vehicles/:id',
    {
      onRequest: requireResident,
      schema: { params: flatItemParams },
    },
    async (request, reply) => {
      const { vehicle } = await vehicleFor(
        residentOf(request).id,
        request.params.flatId,
        request.params.id,
      );
      await db.deleteFrom('vehicles').where('id', '=', vehicle.id).execute();
      return reply.status(204).send();
    },
  );

  return Promise.resolve();
};
