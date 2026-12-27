import { z } from 'zod';
import { plate } from '../../lib/vehicle-number.js';

// My vehicles: cars and bikes per flat.

const vehicleType = z.enum(['car', 'bike']);

export const vehicleSchema = z.object({
  id: z.uuid(),
  type: vehicleType,
  number: z.string(),
  owner: z.object({ memberId: z.uuid(), name: z.string() }),
  addedBy: z.object({ memberId: z.uuid(), name: z.string() }).nullable(),
});

export const vehiclesResponse = z.object({ vehicles: z.array(vehicleSchema) });

export const newVehicleBody = z.object({
  type: vehicleType,
  number: plate,
  // Defaults to the caller.
  ownerMemberId: z.uuid().optional(),
});

export const changeOwnerBody = z.object({ ownerMemberId: z.uuid() });
