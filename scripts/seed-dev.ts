// Development data matching the apps' test accounts, so both apps can sign in against a local
// backend with the numbers they already use (OTP: OTP_TEST_CODE, 123456 in .env.example):
//   +91 95128 88760  resident: owner of A-1204 (Sunrise Heights), tenant of B-305 (Green Valley)
//                    guard: posted at both societies
//   +91 98765 43210  guard without a post ("not assigned")
//   +91 98980 12345  invited family member of A-1204 (joins on first sign-in)
// Safe to run again: rows have fixed ids and are only inserted when missing.
import { Kysely, PostgresDialect, CamelCasePlugin } from 'kysely';
import pg from 'pg';
import type { DB } from '../src/db/schema.js';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to seed a production database.');
  process.exit(1);
}
const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL is not set (copy .env.example to .env)');
  process.exit(1);
}

const db = new Kysely<DB>({
  dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString }) }),
  plugins: [new CamelCasePlugin()],
});

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SUNRISE = id(1);
const GREEN_VALLEY = id(2);
const FLAT_A1204 = id(11);
const FLAT_B305 = id(12);
const AMAN = id(21);
const SURESH = id(32);
const ADMIN = id(33);

try {
  await db.transaction().execute(async trx => {
    await trx
      .insertInto('societies')
      .values([
        {
          id: SUNRISE,
          name: 'Sunrise Heights',
          address: 'Satellite, Ahmedabad',
        },
        {
          id: GREEN_VALLEY,
          name: 'Green Valley Residency',
          address: 'Bopal, Ahmedabad',
        },
      ])
      .onConflict(oc => oc.column('id').doNothing())
      .execute();

    await trx
      .insertInto('flats')
      .values([
        { id: FLAT_A1204, societyId: SUNRISE, label: 'A-1204' },
        { id: FLAT_B305, societyId: GREEN_VALLEY, label: 'B-305' },
      ])
      .onConflict(oc => oc.column('id').doNothing())
      .execute();

    await trx
      .insertInto('users')
      .values([
        // The apps' test number: a resident with two flats, and a guard at both societies.
        { id: AMAN, name: 'Aman Singh', phone: '+919512888760', isGuard: true },
        // A guard not posted anywhere yet.
        {
          id: SURESH,
          name: 'Suresh Yadav',
          phone: '+919876543210',
          isGuard: true,
        },
        // The society admin of Sunrise Heights (web dashboard).
        { id: ADMIN, name: 'Meera Shah', phone: '+919876500001' },
      ])
      // Also skips a number that already has an account (made by the app or a migration).
      .onConflict(oc => oc.doNothing())
      .execute();

    await trx
      .insertInto('memberships')
      .values([
        {
          id: id(41),
          societyId: SUNRISE,
          flatId: FLAT_A1204,
          userId: AMAN,
          name: 'Aman Singh',
          phone: '+919512888760',
          role: 'owner',
          household: 'owner',
          status: 'active',
        },
        {
          id: id(42),
          societyId: SUNRISE,
          flatId: FLAT_A1204,
          name: 'Priya Singh',
          phone: '+919898012345',
          role: 'resident',
          household: 'owner',
          status: 'invited',
          invitedByMemberId: id(41),
          inviteExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
        {
          id: id(43),
          societyId: GREEN_VALLEY,
          flatId: FLAT_B305,
          userId: AMAN,
          name: 'Aman Singh',
          phone: '+919512888760',
          role: 'tenant',
          household: 'tenant',
          status: 'active',
        },
      ])
      .onConflict(oc => oc.column('id').doNothing())
      .execute();

    await trx
      .insertInto('adminAssignments')
      .values({ id: id(61), societyId: SUNRISE, userId: ADMIN })
      .onConflict(oc => oc.column('id').doNothing())
      .execute();

    await trx
      .insertInto('guardAssignments')
      .values([
        { id: id(51), societyId: SUNRISE, userId: AMAN },
        { id: id(52), societyId: GREEN_VALLEY, userId: AMAN },
      ])
      .onConflict(oc => oc.column('id').doNothing())
      .execute();

    // Dues: this month's maintenance for A-1204 (due on the 10th, late fee from the 11th), and
    // last month's, paid.
    const month = (offset: number) => {
      const date = new Date();
      date.setUTCDate(1);
      date.setUTCMonth(date.getUTCMonth() + offset);
      return date.toISOString().slice(0, 7);
    };
    const lastDay = (ym: string) =>
      new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0))
        .toISOString()
        .slice(0, 10);
    await trx
      .insertInto('bills')
      .values([
        {
          id: id(61),
          societyId: SUNRISE,
          flatId: FLAT_A1204,
          periodStart: `${month(-1)}-01`,
          periodEnd: lastDay(month(-1)),
          amount: 5000,
          dueDate: `${month(-1)}-10`,
          lateFeeFrom: `${month(-1)}-11`,
          lateFeePerDay: 50,
          paidAt: new Date(`${month(-1)}-05T10:00:00+05:30`),
        },
        {
          id: id(62),
          societyId: SUNRISE,
          flatId: FLAT_A1204,
          periodStart: `${month(0)}-01`,
          periodEnd: lastDay(month(0)),
          amount: 5000,
          dueDate: `${month(0)}-10`,
          lateFeeFrom: `${month(0)}-11`,
          lateFeePerDay: 50,
        },
      ])
      .onConflict(oc => oc.column('id').doNothing())
      .execute();

    await trx
      .insertInto('amenities')
      .values([
        {
          id: id(71),
          societyId: SUNRISE,
          name: 'Party hall',
          icon: 'party-popper',
          pricePerDay: 5000,
          details: 'Up to 150 guests. Kitchen and sound system included.',
        },
        {
          id: id(72),
          societyId: SUNRISE,
          name: 'Clubhouse',
          icon: 'house',
          pricePerDay: 2000,
          details: 'Indoor games and a lounge for 40.',
        },
        {
          id: id(73),
          societyId: SUNRISE,
          name: 'Gym',
          icon: 'dumbbell',
          details: 'Open to all residents.',
          bookable: false,
          openHours: '6 am – 10 pm',
        },
      ])
      .onConflict(oc => oc.column('id').doNothing())
      .execute();

    await trx
      .insertInto('notices')
      .values([
        {
          id: id(81),
          societyId: SUNRISE,
          title: 'Water supply off on Sunday, 10 am – 2 pm',
          body: 'The overhead tanks are being cleaned. Please store water on Saturday night.',
          priority: 'important',
          expireAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
        },
        {
          id: id(82),
          societyId: SUNRISE,
          title: 'Diwali get-together',
          body: 'Join us in the clubhouse lawn on Saturday at 7 pm. Snacks and music for everyone.',
          expireAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
        },
      ])
      .onConflict(oc => oc.column('id').doNothing())
      .execute();

    await trx
      .insertInto('vehicles')
      .values({
        id: id(91),
        societyId: SUNRISE,
        flatId: FLAT_A1204,
        ownerMemberId: id(41),
        addedByMemberId: id(41),
        type: 'car',
        number: 'GJ01AB1234',
      })
      .onConflict(oc => oc.doNothing())
      .execute();
  });
  console.log('Seeded development data.');
} finally {
  await db.destroy();
}
