/**
 * seed-test-data.mjs — sign-in accounts plus a self-contained test society, for
 * trying the staff app and admin dashboard end to end.
 *
 * NON-DESTRUCTIVE. Unlike scripts/seed.mjs at the repo root (which empties the
 * admins / workers / customers collections and recreates the admin's auth
 * user), this never deletes or recreates anything it did not create itself:
 *
 *   • Accounts: an existing user keeps its uid and role; only its password is
 *     set (and a phone-only user gets the placeholder staff email that phone +
 *     password sign-in needs). A new user is created with the role given.
 *   • Test data: every document id starts with `test_` and carries
 *     `isTestData: true`; `--clean` removes exactly those (plus anything the
 *     app created inside the test society, e.g. an approved test signup).
 *
 * Test residents have NO phone numbers, so the notification / reminder crons
 * have no one to text. The real crons still see the test society while it
 * exists (e.g. monthly billing on the 1st makes bills for it), so run --clean
 * when you are done testing.
 *
 * Usage (from apps/web/; Node 22 needs the flag to load the shared .ts helpers):
 *
 *   node --experimental-strip-types scripts/seed-test-data.mjs \
 *     --password <pw> --admin <email-or-10-digit-phone> [--admin ...] [--role operations]
 *
 *   node --experimental-strip-types scripts/seed-test-data.mjs --clean
 *
 * Each --admin is made an admin (new accounts get --role, default
 * "operations"; existing admins keep their role) and is assigned as the test
 * society's worker when it already has a workers/{uid} profile.
 */

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSessionCars, sessionIdFor } from '../../../packages/firebase/src/societyCars.ts';
import { computeSessionStartAt } from '../../../packages/firebase/src/sessionTime.ts';

const __dir = dirname(fileURLToPath(import.meta.url));
const env = {};
for (const line of readFileSync(resolve(__dir, '../.env.local'), 'utf-8').split('\n')) {
  const t = line.trim();
  if (!t || t.startsWith('#')) continue;
  const i = t.indexOf('=');
  if (i === -1) continue;
  env[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^"(.*)"$/, '$1');
}

const { initializeApp, cert } = await import('firebase-admin/app');
const { getAuth } = await import('firebase-admin/auth');
const { getFirestore, FieldValue, Timestamp } = await import('firebase-admin/firestore');
initializeApp({ credential: cert({
  projectId: env.FIREBASE_ADMIN_PROJECT_ID,
  clientEmail: env.FIREBASE_ADMIN_CLIENT_EMAIL,
  privateKey: env.FIREBASE_ADMIN_PRIVATE_KEY?.replace(/\\n/g, '\n'),
}) });
const auth = getAuth();
const db = getFirestore();

// ── Args ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = name => argv.includes(name);
const values = name => argv.flatMap((a, i) => (a === name && argv[i + 1] ? [argv[i + 1]] : []));
const CLEAN = flag('--clean');
const PASSWORD = values('--password')[0];
const ADMINS = values('--admin');
const NEW_ROLE = values('--role')[0] ?? 'operations';

const SOCIETY_ID = 'test_society_greenview';
const SOCIETY_NAME = 'TEST · Greenview Heights';
const TOWERS = ['Tower A', 'Tower B'];
const STAFF_EMAIL_DOMAIN = 'staff.perfectcleaners.co.in';
const MIN_PASSWORD_LENGTH = 8; // same floor as apps/web/src/lib/staff-email.ts

console.log(`\nProject: ${env.FIREBASE_ADMIN_PROJECT_ID}`);

// ── Clean ────────────────────────────────────────────────────────────────────
if (CLEAN) {
  const COLLECTIONS = ['societies', 'societyBillingConfig', 'customerSocietyRecords', 'pendingApprovals',
    'cleaningSessions', 'cleaningLogs', 'billingRecords', 'paymentLogs', 'notifications'];
  let removed = 0;
  for (const col of COLLECTIONS) {
    const refs = new Map();
    // Ours by id …
    const byId = await db.collection(col).where('isTestData', '==', true).get();
    byId.docs.forEach(d => refs.set(d.id, d.ref));
    // … and anything the app made inside the test society (approved signups, bills, logs).
    const bySociety = await db.collection(col).where('societyId', '==', SOCIETY_ID).get().catch(() => ({ docs: [] }));
    bySociety.docs.forEach(d => refs.set(d.id, d.ref));
    if (col === 'societies') { const s = await db.collection(col).doc(SOCIETY_ID).get(); if (s.exists) refs.set(s.id, s.ref); }
    for (const ref of refs.values()) { await db.recursiveDelete(ref); removed++; }
    if (refs.size) console.log(`  ${col}: removed ${refs.size}`);
  }
  // Take the test society off any worker it was assigned to.
  const assigned = await db.collection('workers').where('assignedSocietyIds', 'array-contains', SOCIETY_ID).get();
  for (const w of assigned.docs) {
    await w.ref.update({
      assignedSocietyIds: FieldValue.arrayRemove(SOCIETY_ID),
      assignedSocietyNames: FieldValue.arrayRemove(SOCIETY_NAME),
    });
    console.log(`  workers/${w.id}: test society unassigned`);
  }
  console.log(`\nDone. Removed ${removed} test document(s). Sign-in accounts were left as they are.\n`);
  process.exit(0);
}

if (!PASSWORD || ADMINS.length === 0) {
  console.error('Usage: node --experimental-strip-types scripts/seed-test-data.mjs --password <pw> --admin <email|phone> [--admin ...] [--role operations]');
  process.exit(1);
}
if (PASSWORD.length < MIN_PASSWORD_LENGTH) {
  console.error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  process.exit(1);
}

// ── 1. Accounts ──────────────────────────────────────────────────────────────
console.log('\n1. Sign-in accounts');
const testWorkers = []; // { id, name } — admins that also have a worker profile
for (const raw of ADMINS) {
  const isEmail = raw.includes('@');
  const digits = raw.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  if (!isEmail && !/^[6-9]\d{9}$/.test(digits)) { console.error(`  ✗ ${raw}: not an email or 10-digit Indian mobile`); process.exit(1); }
  const phone = isEmail ? null : `+91${digits}`;

  let user = null;
  try { user = isEmail ? await auth.getUserByEmail(raw) : await auth.getUserByPhoneNumber(phone); }
  catch (e) { if (e.code !== 'auth/user-not-found') throw e; }

  if (user) {
    // Phone + password sign-in maps the number to the account's email, so a
    // phone-only account needs one — the same placeholder workers get.
    const patch = { password: PASSWORD };
    if (!user.email) patch.email = `${user.uid.toLowerCase()}@${STAFF_EMAIL_DOMAIN}`;
    await auth.updateUser(user.uid, patch);
    console.log(`  ✓ ${raw}: existing account ${user.uid}, password set${patch.email ? ', staff email added' : ''}`);
  } else {
    user = await auth.createUser({ ...(isEmail ? { email: raw, emailVerified: true } : { phoneNumber: phone }), password: PASSWORD });
    if (!isEmail) await auth.updateUser(user.uid, { email: `${user.uid.toLowerCase()}@${STAFF_EMAIL_DOMAIN}` });
    console.log(`  ✓ ${raw}: new account ${user.uid}`);
  }

  const adminRef = db.collection('admins').doc(user.uid);
  const adminSnap = await adminRef.get();
  if (adminSnap.exists) {
    console.log(`    admins/${user.uid} already exists (role: ${adminSnap.data().role ?? 'full'}) — unchanged`);
  } else {
    await adminRef.set({
      role: NEW_ROLE,
      ...(isEmail ? { email: raw } : { phone }),
      name: user.displayName ?? (isEmail ? raw.split('@')[0] : `Admin ${digits.slice(-4)}`),
      createdAt: FieldValue.serverTimestamp(),
    });
    console.log(`    admins/${user.uid} created (role: ${NEW_ROLE})`);
  }

  const workerSnap = await db.collection('workers').doc(user.uid).get();
  if (workerSnap.exists) testWorkers.push({ id: user.uid, name: workerSnap.data().name ?? 'Worker' });
}

// ── 2. Society, towers, pricing ─────────────────────────────────────────────
console.log('\n2. Test society');
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6]; // so there is work whatever day you test
const FEE = 600;
const workerIds = testWorkers.map(w => w.id);
const workerNames = testWorkers.map(w => w.name);
const tag = { isTestData: true };

await db.collection('societies').doc(SOCIETY_ID).set({
  ...tag,
  name: SOCIETY_NAME,
  address: 'Test data — safe to delete', city: 'Ghaziabad', pincode: '201002',
  towers: TOWERS, totalUnits: 40,
  activeResidents: 0, vehicleCount: 0, // set below
  isActive: true,
  contractStart: Timestamp.now(),
  pricePerWash: FEE,
  cleaningSchedule: 'Every day · 7:00 AM',
  contactPerson: { name: 'Test Manager', phone: '', role: 'Facility Manager', email: '' },
  assignedWorkerIds: workerIds,
  towerWorkerAssignments: Object.fromEntries(TOWERS.map(t => [t, workerIds])),
  createdAt: FieldValue.serverTimestamp(),
});
for (const tower of TOWERS) {
  await db.collection('societyBillingConfig').doc(`test_${SOCIETY_ID}_${tower.replace(/\s+/g, '-')}`).set({
    ...tag,
    societyId: SOCIETY_ID, societyName: SOCIETY_NAME, tower,
    monthlyFee: FEE, currency: 'INR', billingDay: 1, billingFrequency: 'monthly',
    cleaningDays: EVERY_DAY, cleaningTimeMinutes: 7 * 60,
    cleaningSchedule: 'Every day · 7:00 AM',
    availableParkingLevels: ['Ground', 'Basement 1'],
    tierPricing: { normal: FEE, premium: 800, ultra: 1000 },
    twoWheelerFee: 200,
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  });
}
for (const w of testWorkers) {
  await db.collection('workers').doc(w.id).update({
    assignedSocietyIds: FieldValue.arrayUnion(SOCIETY_ID),
    assignedSocietyNames: FieldValue.arrayUnion(SOCIETY_NAME),
  });
}
console.log(`  ✓ societies/${SOCIETY_ID} (${TOWERS.join(', ')}), ₹${FEE}/month, every day 7 AM`);
console.log(`  ✓ worker${workerIds.length === 1 ? '' : 's'}: ${workerNames.join(', ') || 'none — no --admin has a worker profile; assign one in Societies'}`);

// ── 3. Residents ─────────────────────────────────────────────────────────────
console.log('\n3. Residents');
const nextMonth = (() => { const d = new Date(); d.setMonth(d.getMonth() + 1, 1); d.setHours(0, 0, 0, 0); return d; })();
const RESIDENTS = [
  // Tower A
  { n: 1, tower: 'Tower A', unit: 'A-101', name: 'Test Aarav Mehta',  level: 'Ground',     slot: 'G-12', time: 7,    pay: 'paid',         cars: [['UP14TS0101', 'Maruti Suzuki', 'Swift', 'car']] },
  { n: 2, tower: 'Tower A', unit: 'A-204', name: 'Test Priya Nair',   level: 'Ground',     slot: 'G-18', time: 7.5,  pay: 'verified',     cars: [['UP14TS0204', 'Hyundai', 'Creta', 'car'], ['UP14TS2204', '', 'Activa', 'two-wheeler']] },
  { n: 3, tower: 'Tower A', unit: 'A-305', name: 'Test Rohan Gupta',  level: 'Basement 1', slot: 'B1-07', time: 8,   pay: 'not_verified', cars: [['UP14TS0305', 'Tata', 'Nexon', 'car']] },
  { n: 4, tower: 'Tower A', unit: 'A-402', name: 'Test Sneha Iyer',   level: 'Basement 1', slot: 'B1-15', time: 8.5, pay: 'not_verified', cars: [['UP14TS0402', 'Honda', 'City', 'car']] },
  { n: 5, tower: 'Tower A', unit: 'A-508', name: 'Test Kabir Singh',  level: 'Basement 1', slot: '',      time: 9,   pay: 'paid',         cars: [['UP14TS0508', 'Kia', 'Seltos', 'car']], deep: true },
  // Tower B
  { n: 6, tower: 'Tower B', unit: 'B-103', name: 'Test Ananya Das',   level: 'Ground',     slot: 'G-30', time: 7,    pay: 'verified',     cars: [['UP14TS1103', 'Toyota', 'Innova', 'car']] },
  { n: 7, tower: 'Tower B', unit: 'B-207', name: 'Test Vikram Rao',   level: 'Ground',     slot: 'G-33', time: 7.75, pay: 'not_verified', cars: [['UP14TS1207', 'Mahindra', 'XUV700', 'car']] },
  { n: 8, tower: 'Tower B', unit: 'B-310', name: 'Test Meera Joshi',  level: 'Basement 1', slot: 'B1-21', time: 8,   pay: 'paid',         cars: [['UP14TS1310', 'Maruti Suzuki', 'Baleno', 'car']], skipToday: true },
  { n: 9, tower: 'Tower B', unit: 'B-412', name: 'Test Arjun Pillai', level: 'Basement 1', slot: 'B1-24', time: 9,   pay: 'not_verified', cars: [['UP14TS1412', 'Skoda', 'Slavia', 'car'], ['UP14TS3412', '', 'Jupiter', 'two-wheeler']] },
  // Paused — shows in People › Paused, not in sessions
  { n: 10, tower: 'Tower B', unit: 'B-501', name: 'Test Ishita Bose', level: 'Ground',     slot: 'G-40', time: 8,    pay: 'not_verified', cars: [['UP14TS1501', 'Hyundai', 'i20', 'car']], status: 'paused' },
];

const today = new Date(); today.setHours(0, 0, 0, 0);
const dayOffset = n => { const d = new Date(today); d.setDate(d.getDate() + n); return d; };

const records = [];
for (const r of RESIDENTS) {
  const id = `test_res_${String(r.n).padStart(2, '0')}`;
  const record = {
    ...tag,
    customerId: `test_cust_${String(r.n).padStart(2, '0')}`,
    customerName: r.name,
    customerPhone: '', // deliberately none: the SMS crons must not text anyone
    societyId: SOCIETY_ID, societyName: SOCIETY_NAME, tower: r.tower,
    unitNumber: r.unit,
    ...(r.slot ? { parkingNumber: r.slot } : {}),
    parkingLevel: r.level,
    cars: r.cars.map(([plate, make, model, category]) => ({ plate, make, model, category })),
    preferredCleaningTime: r.time,
    preferredCleaningDays: EVERY_DAY,
    signupSource: 'bulk_import',
    status: r.status ?? 'active',
    tier: 'normal',
    billingFrequency: 'monthly',
    monthlyFee: FEE + (r.cars.some(c => c[3] === 'two-wheeler') ? 200 : 0),
    nextBillingDate: Timestamp.fromDate(nextMonth),
    paymentStatus: r.pay,
    ...(r.pay !== 'not_verified' ? { paymentMethod: 'UPI', paymentNotes: 'Test payment' } : {}),
    deepCleanAvailable: Boolean(r.deep), deepCleanEnabled: Boolean(r.deep),
    ...(r.deep ? { deepCleanFrequency: 'weekly', deepCleanDay: today.getDay(), deepCleanFee: 400 } : {}),
    // One resident has skipped today, so the "skipped" state shows up.
    skipDates: r.skipToday ? [Timestamp.fromDate(today)] : [],
    rescheduledSlots: [],
    createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
  };
  await db.collection('customerSocietyRecords').doc(id).set(record);
  records.push({ ...record, id, skipDates: r.skipToday ? [today] : [] });
}
const active = records.filter(r => r.status === 'active');
await db.collection('societies').doc(SOCIETY_ID).update({
  activeResidents: active.length,
  vehicleCount: active.reduce((n, r) => n + r.cars.length, 0),
});
console.log(`  ✓ ${active.length} active, ${records.length - active.length} paused`);

// Self-signups waiting in Approvals (no phone, same reason as above).
const PENDING = [
  { n: 1, tower: 'Tower A', unit: 'A-610', name: 'Test Neha Kapoor', plate: 'UP14TS0610', make: 'Tata', model: 'Punch', time: 8 },
  { n: 2, tower: 'Tower B', unit: 'B-605', name: 'Test Dev Malhotra', plate: 'UP14TS1605', make: 'MG', model: 'Hector', time: 9 },
];
for (const p of PENDING) {
  await db.collection('pendingApprovals').doc(`test_approval_${p.n}`).set({
    ...tag,
    societyId: SOCIETY_ID, societyName: SOCIETY_NAME, tower: p.tower,
    unitNumber: p.unit,
    customerId: `test_signup_${p.n}`, customerName: p.name, customerPhone: '',
    carPlate: p.plate, carMake: p.make, carModel: p.model, carCategory: 'car',
    preferredCleaningTime: p.time, preferredCleaningDays: EVERY_DAY,
    tier: 'normal',
    status: 'pending',
    submittedAt: FieldValue.serverTimestamp(),
  });
}
console.log(`  ✓ ${PENDING.length} signups waiting in Approvals`);

// ── 4. Sessions: yesterday (half done → missed backlog), today, tomorrow ────
console.log('\n4. Cleaning sessions');
const now = new Date();
function buildSession(tower, date, doneCount, worker) {
  const owners = active.filter(r => r.tower === tower);
  const wash = buildSessionCars(owners, date, 'wash');
  // buildSessionCars(…, 'deep-clean') does not filter by day — the cron picks
  // the dates first (deepCleanDatesForCustomer); weekly deep cleans fall on deepCleanDay.
  const deep = buildSessionCars(owners.filter(o => o.deepCleanDay === date.getDay()), date, 'deep-clean');
  const cars = [...wash];
  for (const d of deep) {
    const i = cars.findIndex(c => c.customerId === d.customerId && c.carPlate === d.carPlate);
    if (i >= 0) cars[i] = { ...cars[i], services: { ...cars[i].services, deepClean: { status: 'pending' } } };
    else cars.push(d);
  }
  // Mark the first `doneCount` cars' tasks done, as the session API would.
  const logs = [];
  let completed = 0;
  cars.forEach((car, idx) => {
    if (idx >= doneCount || car.status === 'skipped') return;
    const at = new Date(date); at.setHours(7, 10 + idx * 12, 0, 0);
    if (at > now) return;
    const services = Object.fromEntries(Object.entries(car.services).map(([k, t]) => [k, t.status === 'skipped' ? t : { status: 'done', cleanedBy: worker?.id ?? 'test', cleanedAt: at }]));
    completed += Object.values(services).filter(t => t.status === 'done').length;
    cars[idx] = { ...car, services, status: 'done', cleanedBy: worker?.id ?? 'test', cleanedAt: at };
    for (const svc of Object.keys(services)) {
      if (services[svc].status !== 'done') continue;
      logs.push({ car: cars[idx], at, service: svc });
    }
  });
  const totalCars = cars.reduce((n, c) => n + Object.values(c.services).filter(t => t.status !== 'skipped').length, 0);
  const skippedCars = cars.reduce((n, c) => n + Object.values(c.services).filter(t => t.status === 'skipped').length, 0);
  const id = `test_${sessionIdFor(SOCIETY_ID, tower, date)}`;
  return {
    id, logs,
    doc: {
      ...tag,
      societyId: SOCIETY_ID, societyName: SOCIETY_NAME, tower,
      sessionType: 'wash',
      scheduledDate: date,
      startAt: computeSessionStartAt(date, 7 * 60),
      status: completed === 0 ? 'scheduled' : completed >= totalCars ? 'done' : 'inprogress',
      cars, totalCars, completedCars: completed, skippedCars,
      workerIds, workerNames,
      ...(completed ? { startedAt: cars.find(c => c.cleanedAt)?.cleanedAt } : {}),
      createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
    },
  };
}

const worker = testWorkers[0];
const plan = [
  // A full day four days back and a partly-missed yesterday give History and Logs something to show.
  ['Tower B', dayOffset(-4), 99],
  ['Tower A', dayOffset(-1), 3],
  ['Tower A', dayOffset(0), 1],
  ['Tower B', dayOffset(0), 0],
  ['Tower A', dayOffset(1), 0],
  ['Tower B', dayOffset(1), 0],
];
let logCount = 0;
for (const [tower, date, done] of plan) {
  const s = buildSession(tower, date, done, worker);
  await db.collection('cleaningSessions').doc(s.id).set(s.doc);
  for (const [i, l] of s.logs.entries()) {
    await db.collection('cleaningLogs').doc(`test_log_${s.id.slice(5)}_${i}`).set({
      ...tag,
      sessionId: s.id,
      societyId: SOCIETY_ID, societyName: SOCIETY_NAME, tower,
      vehicleRegistration: l.car.carPlate ?? '', vehicleMake: l.car.carMake ?? '', vehicleModel: l.car.carModel ?? '',
      customerId: l.car.customerId, customerName: l.car.customerName ?? '', unitNumber: l.car.unitNumber ?? '',
      workerId: worker?.id ?? 'test', workerName: worker?.name ?? 'Test worker',
      cleanedAt: l.at,
      serviceType: l.service === 'deepClean' ? 'deep-clean' : 'exterior',
      deepClean: l.service === 'deepClean',
      servicePrice: 0, photoUrls: [],
      // Already "processed", so the log cron neither notifies nor bills these.
      notificationSent: true, billed: true,
    });
    logCount++;
  }
  const label = date.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
  console.log(`  ✓ ${tower} · ${label}: ${s.doc.completedCars}/${s.doc.totalCars} done (${s.doc.status})`);
}
console.log(`  ✓ ${logCount} cleaning logs`);

console.log(`
Done. Sign in to the app or the web dashboard with:
${ADMINS.map(a => `  ${a}  /  (the password you passed)`).join('\n')}

Remove the test data later with:
  node --experimental-strip-types scripts/seed-test-data.mjs --clean
`);
process.exit(0);
