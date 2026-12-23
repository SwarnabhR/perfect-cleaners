'use client';

import { useEffect, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import {
  collection, query, where, onSnapshot, doc, getDoc, updateDoc, addDoc, getDocs,
  serverTimestamp, orderBy, limit,
} from 'firebase/firestore';
import { db } from '@pc/firebase';
import type { CustomerSocietyRecord, CleaningLog, Society, DayOfWeek } from '@pc/firebase';
import Nav from '@/components/marketing/Nav';
import Footer from '@/components/marketing/Footer';
import Icon from '@/components/ui/Icon';
import { useCustomerAuth } from '@/lib/auth/CustomerAuthContext';
import AccountTabBar from '../AccountTabBar';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const DAY_MAP: Record<string, DayOfWeek> = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};

const DAY_ORDER: DayOfWeek[] = [0, 1, 2, 3, 4, 5, 6];
const DAY_LABELS: Record<DayOfWeek, string> = { 0: 'Sun', 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat' };

function parseScheduleDays(schedule: string): DayOfWeek[] {
  const daysPart = schedule.split('·')[0] ?? '';
  return daysPart
    .split(',')
    .map(d => DAY_MAP[d.trim()])
    .filter((n): n is DayOfWeek => n !== undefined);
}

function getUpcomingDates(dayIndices: number[], n: number): Date[] {
  const dates: Date[] = [];
  const cursor = new Date();
  cursor.setHours(0, 0, 0, 0);
  cursor.setDate(cursor.getDate() + 1); // start from tomorrow
  // Bounded to just over a year — if dayIndices is empty or malformed (e.g.
  // stale/hand-edited Firestore data), the loop would otherwise never reach
  // `n` matches and hang the tab indefinitely.
  for (let scanned = 0; dates.length < n && scanned < 400; scanned++) {
    if (dayIndices.includes(cursor.getDay())) dates.push(new Date(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
}

function isSameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function formatDateShort(d: Date) {
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
}

function formatTime(hour: number) {
  const h = Math.floor(hour);
  const m = Math.round((hour % 1) * 60);
  const h12 = h % 12 || 12;
  const ampm = h < 12 ? 'AM' : 'PM';
  return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
}

function toDate(v: unknown): Date {
  if (!v) return new Date();
  const maybe = v as { toDate?: () => Date };
  return typeof maybe.toDate === 'function' ? maybe.toDate() : new Date(v as string | number | Date);
}

// ─── Constants ────────────────────────────────────────────────────────────────

// 5:45 AM start (matches the crew's actual start time), then the standard
// 30-minute grid through 11:00 AM — cleaning is a morning-only operation.
const TIME_OPTIONS = [
  { label: formatTime(5.75), value: 5.75 },
  ...Array.from({ length: 11 }, (_, i) => {
    const value = 6 + i * 0.5;
    return { label: formatTime(value), value };
  }),
];

// ─── Styles ───────────────────────────────────────────────────────────────────

const sectionLabel: React.CSSProperties = {
  fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em',
  textTransform: 'uppercase', color: 'var(--pc-fg-3)', margin: '0 0 14px',
};

const metaLabel: React.CSSProperties = {
  fontFamily: 'var(--pc-mono)', fontSize: 9.5, letterSpacing: '0.08em',
  textTransform: 'uppercase', color: 'var(--pc-fg-4)', margin: 0,
};

// ─── Self-signup form ─────────────────────────────────────────────────────────

type LiveSociety = Society & { id: string };

const inputStyle: React.CSSProperties = {
  width: '100%', boxSizing: 'border-box',
  padding: '10px 14px',
  background: 'var(--pc-ink-raised)',
  border: '1px solid var(--pc-line)',
  borderRadius: 8,
  fontFamily: 'var(--pc-sans)', fontSize: 13,
  color: 'var(--pc-fg)', outline: 'none',
};

function SelfSignupForm({
  userId,
  userPhone,
  userName,
}: {
  userId: string;
  userPhone: string;
  userName: string | null;
}) {
  // null until edited, so the number still fills in if the profile loads late.
  const [phoneInput, setPhoneInput] = useState<string | null>(null);
  const phone = phoneInput ?? userPhone.replace(/^\+91/, '');
  const [societies, setSocieties] = useState<LiveSociety[]>([]);
  const [name, setName] = useState(userName ?? '');
  const [societyId, setSocietyId] = useState('');
  const [tower, setTower] = useState('');
  const [unitNumber, setUnitNumber] = useState('');
  const [parkingNumber, setParkingNumber] = useState('');
  const [plate, setPlate] = useState('');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [hasTwoWheeler, setHasTwoWheeler] = useState(false);
  const [twPlate, setTwPlate] = useState('');
  const [twMake, setTwMake] = useState('');
  const [twModel, setTwModel] = useState('');
  const [twoWheelerFee, setTwoWheelerFee] = useState(0);
  const [preferredTime, setPreferredTime] = useState(9);
  const [towerDays, setTowerDays] = useState<DayOfWeek[]>([]);
  const [preferredDays, setPreferredDays] = useState<DayOfWeek[]>([]);
  const [tierPricing, setTierPricing] = useState<{ normal: number; premium: number; ultra: number } | null>(null);
  const [tier, setTier] = useState<'normal' | 'premium' | 'ultra'>('normal');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    getDocs(query(collection(db, 'societies'), where('isActive', '==', true)))
      .then(snap => setSocieties(snap.docs.map(d => ({ id: d.id, ...d.data() } as LiveSociety))))
      .catch(() => {});
  }, []);

  // Fetch the tower's admin-configured allowed cleaning days (+ tier pricing,
  // if this tower has been set up with tiers) once both are picked.
  useEffect(() => {
    if (!societyId || !tower) { setTowerDays([]); setPreferredDays([]); setTierPricing(null); setTwoWheelerFee(0); return; }
    getDocs(query(
      collection(db, 'societyBillingConfig'),
      where('societyId', '==', societyId),
      where('tower', '==', tower),
    )).then(snap => {
      const config = snap.docs[0]?.data();
      const days = (config?.cleaningDays as DayOfWeek[] | undefined)?.length
        ? (config!.cleaningDays as DayOfWeek[])
        : parseScheduleDays((config?.cleaningSchedule as string | undefined) ?? '');
      setTowerDays(days);
      setPreferredDays(days);
      setTierPricing((config?.tierPricing as { normal: number; premium: number; ultra: number } | undefined) ?? null);
      setTwoWheelerFee((config?.twoWheelerFee as number | undefined) ?? 0);
      setTier('normal');
    }).catch(() => { setTowerDays([]); setPreferredDays([]); setTierPricing(null); setTwoWheelerFee(0); });
  }, [societyId, tower]);

  const selectedSociety = societies.find(s => s.id === societyId) ?? null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !societyId || !tower || !unitNumber.trim() || !plate.trim() || (hasTwoWheeler && !twPlate.trim())) {
      setError('Please fill in all required fields.');
      return;
    }
    // Approval happens over a phone call, so a request without a number is stuck.
    if (!/^[6-9]\d{9}$/.test(phone)) {
      setError('Enter a 10-digit mobile number starting with 6, 7, 8 or 9.');
      return;
    }
    const customerPhone = `+91${phone}`;
    setError(''); setSubmitting(true);
    try {
      const carPlate = plate.trim().toUpperCase();
      const societyName = selectedSociety?.name ?? '';

      // Tier is finalized into monthlyFee at admin-approval time (same as the
      // rest of billing config) — here it's just carried along on both docs
      // so the approval step knows which tier the resident picked.
      const chosenTier = tierPricing ? tier : undefined;
      const twoWheelerVehicle = hasTwoWheeler
        ? { plate: twPlate.trim().toUpperCase(), make: twMake.trim(), model: twModel.trim(), category: 'two-wheeler' as const }
        : null;

      await addDoc(collection(db, 'pendingApprovals'), {
        societyId, societyName, tower,
        unitNumber:            unitNumber.trim(),
        ...(parkingNumber.trim() ? { parkingNumber: parkingNumber.trim() } : {}),
        customerId:            userId,
        customerName:          name.trim(),
        customerPhone,
        carPlate, carMake: make.trim(), carModel: model.trim(), carCategory: 'car',
        ...(twoWheelerVehicle ? { twoWheelerPlate: twoWheelerVehicle.plate, twoWheelerMake: twoWheelerVehicle.make, twoWheelerModel: twoWheelerVehicle.model } : {}),
        preferredCleaningTime: preferredTime,
        preferredCleaningDays: preferredDays,
        ...(chosenTier ? { tier: chosenTier } : {}),
        status:                'pending',
        submittedAt:           serverTimestamp(),
      });

      await addDoc(collection(db, 'customerSocietyRecords'), {
        customerId:            userId,
        customerPhone,
        societyId, societyName, tower,
        unitNumber:            unitNumber.trim(),
        ...(parkingNumber.trim() ? { parkingNumber: parkingNumber.trim() } : {}),
        cars: [
          { plate: carPlate, make: make.trim(), model: model.trim(), category: 'car' as const },
          ...(twoWheelerVehicle ? [twoWheelerVehicle] : []),
        ],
        preferredCleaningTime: preferredTime,
        preferredCleaningDays: preferredDays,
        signupSource:          'self_signup',
        status:                'pending',
        ...(chosenTier ? { tier: chosenTier } : {}),
        monthlyFee:            (tierPricing ? tierPricing[tier] : 0) + (hasTwoWheeler ? twoWheelerFee : 0),
        nextBillingDate:       new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        paymentStatus:         'not_verified',
        skipDates:             [],
        rescheduledSlots:      [],
        createdAt:             serverTimestamp(),
        updatedAt:             serverTimestamp(),
      });
      // The onSnapshot listener on this page will detect the new record and switch to the pending UI.
    } catch (err: unknown) {
      setError('Something went wrong. Please try again.');
      console.error('[SelfSignup]', err);
      setSubmitting(false);
    }
  }

  const fieldLabel: React.CSSProperties = {
    fontFamily: 'var(--pc-mono)', fontSize: 9.5, letterSpacing: '0.08em',
    textTransform: 'uppercase', color: 'var(--pc-fg-4)', display: 'block', marginBottom: 6,
  };

  return (
    <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--pc-space-6)' }}>
      <div style={{ background: 'var(--pc-card)', border: '1px solid var(--pc-line)', borderRadius: 'var(--pc-radius-md)', padding: 'var(--pc-space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--pc-space-5)' }}>

        {/* Your name */}
        <div>
          <label style={fieldLabel}>Your name *</label>
          <input
            type="text" required value={name} onChange={e => setName(e.target.value)}
            placeholder="Full name" style={inputStyle}
          />
        </div>

        {/* Phone */}
        <div>
          <label style={fieldLabel} htmlFor="signup-phone">Mobile number *</label>
          <input
            id="signup-phone" type="tel" inputMode="numeric" autoComplete="tel-national" required
            value={phone} onChange={e => setPhoneInput(e.target.value.replace(/\D/g, '').slice(0, 10))}
            placeholder="98765 43210" style={inputStyle}
          />
          <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 12, color: 'var(--pc-fg-4)', margin: '6px 0 0' }}>
            We call this number to confirm. If your society already registered you, use the same number.
          </p>
        </div>

        {/* Society + tower */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div>
            <label style={fieldLabel}>Society *</label>
            <select
              required value={societyId}
              onChange={e => { setSocietyId(e.target.value); setTower(''); }}
              style={{ ...inputStyle, cursor: 'pointer' }}
            >
              <option value="">Select society…</option>
              {societies.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <label style={fieldLabel}>Tower *</label>
            <select
              required value={tower}
              onChange={e => setTower(e.target.value)}
              disabled={!selectedSociety}
              style={{ ...inputStyle, cursor: selectedSociety ? 'pointer' : 'not-allowed', opacity: selectedSociety ? 1 : 0.5 }}
            >
              <option value="">Select tower…</option>
              {(selectedSociety?.towers ?? []).map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
        </div>

        {/* Flat / unit — the address the worker actually needs to find the car */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div>
            <label style={fieldLabel}>Flat / unit number *</label>
            <input
              type="text" required value={unitNumber} onChange={e => setUnitNumber(e.target.value)}
              placeholder="e.g. B-1204" style={inputStyle}
            />
          </div>
          <div>
            <label style={fieldLabel}>Parking / spot no.</label>
            <input
              type="text" value={parkingNumber} onChange={e => setParkingNumber(e.target.value)}
              placeholder="e.g. P-42 (optional)" style={inputStyle}
            />
          </div>
        </div>

        {/* Car details */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 12 }}>
          <div>
            <label style={fieldLabel}>Car plate *</label>
            <input
              type="text" required value={plate} onChange={e => setPlate(e.target.value)}
              placeholder="DL 01 AB 1234" style={inputStyle}
            />
          </div>
          <div>
            <label style={fieldLabel}>Make</label>
            <input
              type="text" value={make} onChange={e => setMake(e.target.value)}
              placeholder="Maruti, Honda…" style={inputStyle}
            />
          </div>
          <div>
            <label style={fieldLabel}>Model</label>
            <input
              type="text" value={model} onChange={e => setModel(e.target.value)}
              placeholder="Swift, City…" style={inputStyle}
            />
          </div>
        </div>

        {/* Two-wheeler — optional, only offered once the tower has priced one */}
        {twoWheelerFee > 0 && (
          <div style={{ borderTop: '1px solid var(--pc-line)', paddingTop: 'var(--pc-space-4)' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
              <input
                type="checkbox" checked={hasTwoWheeler}
                onChange={e => setHasTwoWheeler(e.target.checked)}
                style={{ accentColor: 'var(--pc-sage)', width: 15, height: 15 }}
              />
              <Icon name="bike" size={14} color="var(--pc-fg-3)" />
              <span style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)' }}>
                I also have a bike/scooter (+₹{twoWheelerFee.toLocaleString('en-IN')}/mo)
              </span>
            </label>
            {hasTwoWheeler && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 12, marginTop: 12 }}>
                <div>
                  <label style={fieldLabel}>Plate *</label>
                  <input type="text" required value={twPlate} onChange={e => setTwPlate(e.target.value)} placeholder="DL 01 AB 5678" style={inputStyle} />
                </div>
                <div>
                  <label style={fieldLabel}>Make</label>
                  <input type="text" value={twMake} onChange={e => setTwMake(e.target.value)} placeholder="Honda, TVS…" style={inputStyle} />
                </div>
                <div>
                  <label style={fieldLabel}>Model</label>
                  <input type="text" value={twModel} onChange={e => setTwModel(e.target.value)} placeholder="Activa, Jupiter…" style={inputStyle} />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Tier — only shown once the tower has tier pricing configured */}
      {tierPricing && (
        <div>
          <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--pc-fg-3)', margin: '0 0 14px' }}>CHOOSE YOUR PLAN</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 8 }}>
            {([
              { key: 'normal' as const,  label: 'Normal' },
              { key: 'premium' as const, label: 'Premium' },
              { key: 'ultra' as const,   label: 'Ultra Premium' },
            ]).map(({ key, label }) => {
              const selected = tier === key;
              return (
                <button key={key} type="button" onClick={() => setTier(key)} style={{
                  padding: '14px 12px', borderRadius: 8, textAlign: 'center',
                  background: selected ? 'var(--pc-sage)' : 'var(--pc-ink-raised)',
                  border: `1px solid ${selected ? 'var(--pc-sage-hi)' : 'var(--pc-line)'}`,
                  cursor: 'pointer',
                }}>
                  <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, fontWeight: 600, color: selected ? 'var(--pc-sage-ink)' : 'var(--pc-fg)', margin: '0 0 4px' }}>
                    {label}
                  </p>
                  <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 12, color: selected ? 'var(--pc-sage-ink)' : 'var(--pc-fg-3)', margin: 0 }}>
                    ₹{tierPricing[key].toLocaleString('en-IN')}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Day preference — only once a tower's allowed days are known */}
      {towerDays.length > 0 && (
        <div>
          <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--pc-fg-3)', margin: '0 0 14px' }}>PREFERRED CLEANING DAYS</p>
          <div style={{ background: 'var(--pc-card)', border: '1px solid var(--pc-line)', borderRadius: 'var(--pc-radius-md)', padding: 'var(--pc-space-5)' }}>
            <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 9.5, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--pc-fg-4)', margin: '0 0 14px' }}>This tower is cleaned on</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {DAY_ORDER.filter(d => towerDays.includes(d)).map(day => {
                const selected = preferredDays.includes(day);
                return (
                  <button key={day} type="button" onClick={() => setPreferredDays(days => {
                    const next = selected ? days.filter(d => d !== day) : [...days, day];
                    return next.length > 0 ? next : days;
                  })} style={{
                    padding: '10px 16px', borderRadius: 8, textAlign: 'center',
                    background: selected ? 'var(--pc-sage)' : 'var(--pc-ink-raised)',
                    border: `1px solid ${selected ? 'var(--pc-sage-hi)' : 'var(--pc-line)'}`,
                    fontFamily: 'var(--pc-sans)', fontSize: 13,
                    color: selected ? 'var(--pc-sage-ink)' : 'var(--pc-fg-3)',
                    cursor: 'pointer',
                  }}>
                    {DAY_LABELS[day]}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Time preference */}
      <div>
        <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--pc-fg-3)', margin: '0 0 14px' }}>PREFERRED CLEANING TIME</p>
        <div style={{ background: 'var(--pc-card)', border: '1px solid var(--pc-line)', borderRadius: 'var(--pc-radius-md)', padding: 'var(--pc-space-5)' }}>
          <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 9.5, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--pc-fg-4)', margin: '0 0 14px' }}>Select your preferred slot</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(100px, 1fr))', gap: 8 }}>
            {TIME_OPTIONS.map(opt => {
              const selected = preferredTime === opt.value;
              return (
                <button key={opt.value} type="button" onClick={() => setPreferredTime(opt.value)} style={{
                  padding: '10px 0', borderRadius: 8, textAlign: 'center',
                  background: selected ? 'var(--pc-sage)' : 'var(--pc-ink-raised)',
                  border: `1px solid ${selected ? 'var(--pc-sage-hi)' : 'var(--pc-line)'}`,
                  fontFamily: 'var(--pc-sans)', fontSize: 13,
                  color: selected ? 'var(--pc-sage-ink)' : 'var(--pc-fg-3)',
                  cursor: 'pointer',
                  transition: 'background 0.15s ease, border-color 0.15s ease, color 0.15s ease',
                }}>
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {error && (
        <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-danger)', margin: 0 }}>{error}</p>
      )}

      <button
        type="submit" disabled={submitting}
        style={{
          padding: '14px 28px', borderRadius: 999,
          background: submitting ? 'var(--pc-card-hi)' : 'var(--pc-warm)',
          border: 'none', color: 'var(--pc-ink)',
          fontFamily: 'var(--pc-sans)', fontSize: 14, fontWeight: 600,
          letterSpacing: '0.04em', textTransform: 'uppercase',
          cursor: submitting ? 'not-allowed' : 'pointer',
          opacity: submitting ? 0.7 : 1,
          transition: 'background 0.15s ease, opacity 0.15s ease',
          alignSelf: 'flex-start',
        }}
      >
        {submitting ? 'Submitting…' : 'Request Enrolment'}
      </button>
    </form>
  );
}

// ─── Today status card ─────────────────────────────────────────────────────────

interface TodayStatus {
  status: 'pending' | 'in_progress' | 'done' | 'skipped' | null;
  preferredTime: number | null;
  cleanedAt: string | null;
}

function TodayStatusCard({
  today,
  isSkippedToday,
  isRescheduling,
  hasReschedule,
  effectiveTime,
  saving,
  onToggleReschedule,
  onToggleSkip,
  onPickTime,
  onResetReschedule,
}: {
  today: TodayStatus;
  isSkippedToday: boolean;
  isRescheduling: boolean;
  hasReschedule: boolean;
  effectiveTime: number;
  saving: boolean;
  onToggleReschedule: () => void;
  onToggleSkip: () => void;
  onPickTime: (hour: number) => void;
  onResetReschedule: () => void;
}) {
  if (today.status == null) return null;

  const done    = today.status === 'done';
  const skipped = today.status === 'skipped' || isSkippedToday;
  const tickColor = done ? 'var(--pc-success)' : skipped ? 'var(--pc-fg-4)' : 'var(--pc-warning)';

  return (
    <section>
      <p style={sectionLabel}>TODAY</p>
      <div style={{
        padding: 'var(--pc-space-5)',
        background: 'var(--pc-card)',
        border: `1px solid ${done ? 'var(--pc-success)' : skipped ? 'var(--pc-line)' : 'var(--pc-warning)'}`,
        borderRadius: 'var(--pc-radius-md)',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Icon name={done ? 'check-circle' : skipped ? 'x-circle' : 'clock'} size={18} color={tickColor} />
            <div>
              <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, fontWeight: 500, color: 'var(--pc-fg)', margin: 0 }}>
                {done ? 'Your car was cleaned today' : skipped ? 'Not available today' : `Scheduled today, ${formatTime(effectiveTime)}`}
              </p>
              {done && (
                <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 12, color: 'var(--pc-fg-4)', margin: '2px 0 0' }}>
                  Locked — today’s slot can no longer be changed.
                </p>
              )}
            </div>
          </div>
          {!done && !skipped && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
              <button
                type="button"
                disabled={saving}
                onClick={onToggleReschedule}
                style={{
                  padding: '5px 12px', borderRadius: 999,
                  border: '1px solid var(--pc-info)',
                  background: isRescheduling ? 'var(--pc-info)' : 'transparent',
                  cursor: saving ? 'not-allowed' : 'pointer',
                  fontFamily: 'var(--pc-sans)', fontSize: 12,
                  color: isRescheduling ? 'white' : 'var(--pc-info)',
                  opacity: saving ? 0.5 : 1,
                }}
              >
                Time
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={onToggleSkip}
                style={{
                  padding: '5px 14px', borderRadius: 999,
                  border: '1px solid currentColor', background: 'transparent',
                  cursor: saving ? 'not-allowed' : 'pointer',
                  fontFamily: 'var(--pc-sans)', fontSize: 12,
                  color: 'var(--pc-fg-3)',
                  opacity: saving ? 0.5 : 1,
                }}
              >
                Skip
              </button>
            </div>
          )}
        </div>

        {isRescheduling && (
          <div style={{
            marginTop: 14, padding: 'var(--pc-space-4) var(--pc-space-5)',
            background: 'var(--pc-ink-raised)',
            border: '1px solid var(--pc-line)',
            borderRadius: 'var(--pc-radius-sm)',
          }}>
            <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 9.5, color: 'var(--pc-fg-4)', margin: '0 0 10px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
              Change today’s time
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {TIME_OPTIONS.filter(opt => opt.value !== effectiveTime).map(opt => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onPickTime(opt.value)}
                  style={{
                    padding: '8px 14px', borderRadius: 6,
                    background: 'var(--pc-card)',
                    border: '1px solid var(--pc-line)',
                    fontFamily: 'var(--pc-sans)', fontSize: 12,
                    color: 'var(--pc-fg-2)',
                    cursor: 'pointer',
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              {hasReschedule && (
                <button
                  type="button"
                  onClick={onResetReschedule}
                  style={{
                    padding: '5px 12px', borderRadius: 6,
                    background: 'transparent',
                    border: '1px solid var(--pc-danger)',
                    fontFamily: 'var(--pc-sans)', fontSize: 11,
                    color: 'var(--pc-danger)',
                    cursor: 'pointer',
                  }}
                >
                  Reset to default
                </button>
              )}
              <button
                type="button"
                onClick={onToggleReschedule}
                style={{
                  padding: '5px 12px', borderRadius: 6,
                  background: 'transparent',
                  border: '1px solid var(--pc-line)',
                  fontFamily: 'var(--pc-sans)', fontSize: 11,
                  color: 'var(--pc-fg-3)',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

// ─── Time preference section ──────────────────────────────────────────────────

function TimePreferenceSection({
  activeTime,
  saving,
  onSelect,
  locked = false,
}: {
  activeTime: number;
  saving: boolean;
  onSelect: (h: number) => void;
  locked?: boolean;
}) {
  return (
    <section>
      <p style={sectionLabel}>PREFERRED CLEANING TIME</p>
      <div style={{ background: 'var(--pc-card)', border: '1px solid var(--pc-line)', borderRadius: 'var(--pc-radius-md)', padding: 'var(--pc-space-5)' }}>
        {locked && (
          <div style={{ marginBottom: 'var(--pc-space-4)', padding: 'var(--pc-space-3) var(--pc-space-4)', background: 'color-mix(in srgb, var(--pc-warning) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--pc-warning) 25%, transparent)', borderRadius: 'var(--pc-radius-sm)' }}>
            <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 12, color: 'var(--pc-warning)', margin: 0, lineHeight: 1.5 }}>
              Your preference is saved and will take effect once your enrolment is approved.
            </p>
          </div>
        )}
        <p style={{ ...metaLabel, marginBottom: 14 }}>Select your preferred slot</p>
        {/* 5-col grid — wraps to fewer cols on narrow screens */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(100px, 1fr))', gap: 8 }}>
          {TIME_OPTIONS.map(opt => {
            const selected = activeTime === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                disabled={saving || locked}
                onClick={() => onSelect(opt.value)}
                style={{
                  padding: '10px 0', borderRadius: 8, textAlign: 'center',
                  background: selected ? 'var(--pc-sage)' : 'var(--pc-ink-raised)',
                  border: `1px solid ${selected ? 'var(--pc-sage-hi)' : 'var(--pc-line)'}`,
                  fontFamily: 'var(--pc-sans)', fontSize: 13,
                  color: selected ? 'var(--pc-sage-ink)' : 'var(--pc-fg-3)',
                  cursor: saving || locked ? 'default' : 'pointer',
                  opacity: saving ? 0.5 : 1,
                  transition: 'background 0.15s ease, border-color 0.15s ease, color 0.15s ease',
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 12, color: 'var(--pc-fg-4)', margin: '14px 0 0', lineHeight: 1.5 }}>
          Workers will arrive at this time on your scheduled cleaning days. Changes apply from the next session.
        </p>
      </div>
    </section>
  );
}

// ─── Day preference section ───────────────────────────────────────────────────

function CleaningDaysSection({
  allowedDays,
  activeDays,
  saving,
  onSave,
}: {
  allowedDays: DayOfWeek[];
  activeDays: DayOfWeek[];
  saving: boolean;
  onSave: (days: DayOfWeek[]) => void;
}) {
  const [selected, setSelected] = useState<DayOfWeek[]>(activeDays);

  useEffect(() => { setSelected(activeDays); }, [activeDays.join(',')]);

  function toggle(day: DayOfWeek) {
    const next = selected.includes(day) ? selected.filter(d => d !== day) : [...selected, day];
    if (next.length === 0) return;
    setSelected(next);
    onSave(next);
  }

  if (allowedDays.length === 0) return null;

  return (
    <section>
      <p style={sectionLabel}>PREFERRED CLEANING DAYS</p>
      <div style={{ background: 'var(--pc-card)', border: '1px solid var(--pc-line)', borderRadius: 'var(--pc-radius-md)', padding: 'var(--pc-space-5)' }}>
        <p style={{ ...metaLabel, marginBottom: 14 }}>Your tower is cleaned on</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {DAY_ORDER.filter(d => allowedDays.includes(d)).map(day => {
            const isSelected = selected.includes(day);
            return (
              <button
                key={day}
                type="button"
                disabled={saving}
                onClick={() => toggle(day)}
                style={{
                  padding: '10px 16px', borderRadius: 8, textAlign: 'center',
                  background: isSelected ? 'var(--pc-sage)' : 'var(--pc-ink-raised)',
                  border: `1px solid ${isSelected ? 'var(--pc-sage-hi)' : 'var(--pc-line)'}`,
                  fontFamily: 'var(--pc-sans)', fontSize: 13,
                  color: isSelected ? 'var(--pc-sage-ink)' : 'var(--pc-fg-3)',
                  cursor: saving ? 'default' : 'pointer',
                  opacity: saving ? 0.5 : 1,
                  transition: 'background 0.15s ease, border-color 0.15s ease, color 0.15s ease',
                }}
              >
                {DAY_LABELS[day]}
              </button>
            );
          })}
        </div>
        <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 12, color: 'var(--pc-fg-4)', margin: '14px 0 0', lineHeight: 1.5 }}>
          Only the days your tower is cleaned on can be selected. Changes apply from the next session.
        </p>
      </div>
    </section>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function CleaningPage() {
  const { user, loading, phone } = useCustomerAuth();
  const router   = useRouter();
  const pathname = usePathname();

  type RecordState = (CustomerSocietyRecord & { id: string }) | null | 'loading';
  const [record,     setRecord]     = useState<RecordState>('loading');
  const [schedule,   setSchedule]   = useState('');
  const [towerDays,  setTowerDays]  = useState<DayOfWeek[]>([]);
  const [logs,       setLogs]       = useState<(CleaningLog & { id: string })[]>([]);
  const [saving,         setSaving]         = useState(false);
  const [ratingLogId,    setRatingLogId]    = useState<string | null>(null);
  const [reschedulingDate, setReschedulingDate] = useState<string | null>(null);
  const [today, setToday] = useState<TodayStatus>({ status: null, preferredTime: null, cleanedAt: null });

  // Today's actual car status, from the already-generated session doc (customers
  // have no direct Firestore read access to cleaningSessions — see /api/session/today).
  // Polled rather than live-listened since there's no realtime channel available here.
  useEffect(() => {
    if (!user || !record || record === 'loading' || record.status !== 'active') {
      setToday({ status: null, preferredTime: null, cleanedAt: null });
      return;
    }
    let cancelled = false;
    async function fetchToday() {
      try {
        const token = await user!.getIdToken();
        const res = await fetch('/api/session/today', { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok || cancelled) return;
        setToday(await res.json());
      } catch { /* keep last known status on transient failure */ }
    }
    fetchToday();
    const interval = setInterval(fetchToday, 45_000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [user, record === 'loading' ? 'loading' : record?.status, record === 'loading' ? undefined : record?.id]);

  async function rateLog(logId: string, rating: number) {
    if (!user) return;
    setRatingLogId(logId);
    setLogs(ls => ls.map(l => l.id === logId ? { ...l, rating } : l)); // optimistic
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/cleaning-log/rate', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body:    JSON.stringify({ logId, rating }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? 'Failed to submit rating.');
      }
    } catch {
      // Revert the optimistic update on failure
      setLogs(ls => ls.map(l => l.id === logId ? { ...l, rating: undefined } : l));
    } finally {
      setRatingLogId(null);
    }
  }

  useEffect(() => {
    if (!loading && !user) router.replace('/signin?from=/account/cleaning');
  }, [user, loading, router]);

  // Live society record
  useEffect(() => {
    if (!user) return;
    const q = query(
      collection(db, 'customerSocietyRecords'),
      where('customerId', '==', user.uid),
    );
    let claimAttempted = false;
    return onSnapshot(
      q,
      snap => {
        if (snap.empty) {
          setRecord(null);
          // An admin may have enrolled this resident by phone before they
          // ever signed in (customerId = `admin_<phone>`, not a real uid —
          // see (admin)/customer-enrollments's "Add customer" flow). If we
          // find that record now, claim it under this account so it shows
          // up here going forward instead of prompting self-signup again.
          // One attempt per mount; the primary listener above re-fires once
          // the claim lands, since the record's customerId now matches.
          // Only a phone in the sign-in token is proof enough to do this here:
          // email and Google accounts typed theirs in, so an admin links them
          // when approving their request (lib/link-enrolment.ts).
          if (!claimAttempted && user.phoneNumber) {
            claimAttempted = true;
            getDocs(query(
              collection(db, 'customerSocietyRecords'),
              where('customerPhone', '==', user.phoneNumber),
            )).then(byPhone => {
              const unclaimed = byPhone.docs.find(d => (d.data().customerId as string | undefined)?.startsWith('admin_'));
              if (unclaimed) {
                return updateDoc(unclaimed.ref, { customerId: user.uid, updatedAt: serverTimestamp() });
              }
            }).catch(() => {});
          }
          return;
        }
        const d    = snap.docs[0];
        const data = d.data();
        const rec: CustomerSocietyRecord & { id: string } = {
          ...(data as unknown as CustomerSocietyRecord),
          id: d.id,
          skipDates:        (data.skipDates ?? []).map(toDate),
          rescheduledSlots: ((data.rescheduledSlots ?? []) as { date: unknown; fromTime: number; toTime: number }[]).map(s => ({
            ...s, date: toDate(s.date),
          })),
          createdAt:       toDate(data.createdAt),
          updatedAt:       toDate(data.updatedAt),
          nextBillingDate: toDate(data.nextBillingDate),
          lastBilledDate:  data.lastBilledDate ? toDate(data.lastBilledDate) : undefined,
        };
        setRecord(rec);
        getDoc(doc(db, 'societies', rec.societyId)).then(s => {
          if (s.exists()) setSchedule(s.data().cleaningSchedule ?? '');
        });
        getDocs(query(
          collection(db, 'societyBillingConfig'),
          where('societyId', '==', rec.societyId),
          where('tower', '==', rec.tower),
        )).then(cfgSnap => {
          const config = cfgSnap.docs[0]?.data();
          const days = (config?.cleaningDays as DayOfWeek[] | undefined)?.length
            ? (config!.cleaningDays as DayOfWeek[])
            : parseScheduleDays((config?.cleaningSchedule as string | undefined) ?? '');
          setTowerDays(days);
        }).catch(() => {});
      },
      // On error (e.g. permission denied) treat as not enrolled so the page isn't blank
      () => setRecord(null),
    );
  }, [user?.uid]);

  // Recent cleaning logs (last 5)
  useEffect(() => {
    if (!user) return;
    const q = query(
      collection(db, 'cleaningLogs'),
      where('customerId', '==', user.uid),
      orderBy('cleanedAt', 'desc'),
      limit(5),
    );
    return onSnapshot(q, snap => {
      setLogs(snap.docs.map(d => ({
        ...(d.data() as unknown as CleaningLog),
        id:        d.id,
        cleanedAt: toDate(d.data().cleanedAt),
      })));
    });
  }, [user?.uid]);

  // Routed through /api/customer/unavailability (rather than a direct
  // updateDoc) so the same request also resyncs any cleaningSessions doc
  // already generated for the affected date — otherwise a skip/reschedule/
  // permanentTime change made after that week's session exists would update
  // this record but never reach the worker's actual car list.
  async function postUnavailability(body: Record<string, unknown>) {
    if (!record || record === 'loading' || !user) return;
    setSaving(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/customer/unavailability', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body:    JSON.stringify({ recordId: record.id, ...body }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        console.error('[CleaningAccount] unavailability update failed:', data.error);
      }
    } catch (err) {
      console.error('[CleaningAccount] unavailability update failed:', err);
    } finally {
      setSaving(false);
    }
  }

  async function toggleSkip(date: Date) {
    await postUnavailability({ action: 'toggleSkip', date: date.toISOString() });
  }

  async function savePermanentTime(hour: number) {
    await postUnavailability({ action: 'permanentTime', hour });
  }

  async function savePreferredDays(days: DayOfWeek[]) {
    if (!record || record === 'loading' || days.length === 0) return;
    await postUnavailability({ action: 'preferredDays', days });
  }

  function getRescheduledForDate(date: Date) {
    if (!record || record === 'loading') return undefined;
    return (record.rescheduledSlots ?? []).find(s => isSameDay(s.date, date));
  }

  function dateKey(date: Date) {
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
  }

  function getEffectiveTime(date: Date): number {
    const rescheduled = getRescheduledForDate(date);
    if (rescheduled) return rescheduled.toTime;
    return activeTime;
  }

  async function toggleReschedule(date: Date, toTime: number) {
    setReschedulingDate(null);
    await postUnavailability({ action: 'reschedule', date: date.toISOString(), toTime });
  }

  async function clearReschedule(date: Date) {
    setReschedulingDate(null);
    await postUnavailability({ action: 'clearReschedule', date: date.toISOString() });
  }

  if (loading || record === 'loading') return (
    <div style={{ minHeight: '100vh', background: 'var(--pc-ink)', display: 'flex', flexDirection: 'column' }}>
      <Nav />
    </div>
  );
  if (!user) return null;

  const fallbackDays  = schedule ? parseScheduleDays(schedule) : [];
  const allowedDays   = towerDays.length > 0 ? towerDays : fallbackDays;
  const preferredDays = record?.preferredCleaningDays?.length
    ? record.preferredCleaningDays
    : allowedDays;
  const upcomingDates = preferredDays.length > 0 ? getUpcomingDates(preferredDays, 6) : [];
  const activeTime    = record
    ? (record.permanentTime ?? record.preferredCleaningTime ?? 9)
    : 9;

  return (
    <div style={{ minHeight: '100vh', background: 'var(--pc-ink)', display: 'flex', flexDirection: 'column' }}>
      <Nav />

      <main style={{
        flex: 1, maxWidth: 800, width: '100%', margin: '0 auto',
        padding: 'var(--pc-space-12) var(--pc-space-6) var(--pc-space-20)',
        display: 'flex', flexDirection: 'column', gap: 'var(--pc-space-8)',
      }}>

        {/* Page header */}
        <div>
          <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--pc-fg-3)', margin: '0 0 10px' }}>
            [ACCOUNT]
          </p>
          <h1 style={{ fontFamily: 'var(--pc-serif)', fontSize: 'clamp(28px, 5vw, 44px)', fontWeight: 400, color: 'var(--pc-fg)', letterSpacing: '-0.02em', lineHeight: 1.05, margin: 0 }}>
            My cleaning schedule.
          </h1>
        </div>

        <AccountTabBar pathname={pathname} />

        {/* ── Not enrolled ──────────────────────────────────────────────────── */}
        {record === null && (
          <>
            <div>
              <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--pc-fg-4)', margin: '0 0 8px' }}>[NOT ENROLLED]</p>
              <p style={{ fontFamily: 'var(--pc-serif)', fontSize: 26, color: 'var(--pc-fg)', letterSpacing: '-0.02em', margin: '0 0 6px' }}>
                Join the society programme.
              </p>
              <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, color: 'var(--pc-fg-3)', lineHeight: 1.6, margin: 0 }}>
                Your car gets cleaned every week — no booking, no chasing. Fill in your details and we’ll call to confirm.
              </p>
            </div>
            {user && (
              <SelfSignupForm
                userId={user.uid}
                userPhone={phone}
                userName={user.displayName}
              />
            )}
          </>
        )}

        {/* ── Pending approval ──────────────────────────────────────────────── */}
        {record && record.status === 'pending' && (
          <>
            <div style={{ background: 'color-mix(in srgb, var(--pc-warning) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--pc-warning) 30%, transparent)', borderRadius: 'var(--pc-radius-md)', padding: 'var(--pc-space-6)' }}>
              <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--pc-warning)', margin: '0 0 8px' }}>
                [PENDING APPROVAL]
              </p>
              <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 15, fontWeight: 500, color: 'var(--pc-fg)', margin: '0 0 6px' }}>
                Your registration is under review.
              </p>
              <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', lineHeight: 1.6, margin: 0 }}>
                We’ll call you to verify your details and confirm your slot. You’ll receive an SMS once approved — usually within 24 hours.
              </p>
            </div>

            {/* Day + time preference — editable even before approval */}
            <CleaningDaysSection
              allowedDays={allowedDays}
              activeDays={preferredDays}
              saving={saving}
              onSave={savePreferredDays}
            />
            <TimePreferenceSection
              activeTime={activeTime}
              saving={saving}
              onSelect={savePermanentTime}
              locked={false}
            />

            {/* Still show the summary of what was submitted */}
            <section>
              <p style={sectionLabel}>SUBMITTED DETAILS</p>
              <div style={{ background: 'var(--pc-card)', border: '1px solid var(--pc-line)', borderRadius: 'var(--pc-radius-md)', padding: 'var(--pc-space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--pc-space-4)' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--pc-space-4)' }}>
                  {[
                    { label: 'Society',  val: record.societyName },
                    { label: 'Tower',    val: record.tower       },
                  ].map(({ label, val }) => (
                    <div key={label}>
                      <p style={metaLabel}>{label}</p>
                      <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, color: 'var(--pc-fg)', margin: '4px 0 0' }}>{val}</p>
                    </div>
                  ))}
                </div>
                <div style={{ paddingTop: 'var(--pc-space-3)', borderTop: '1px solid var(--pc-line)' }}>
                  <p style={metaLabel}>Registered cars</p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                    {record.cars.map((car, i) => (
                      <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                        {car.category === 'two-wheeler' && <Icon name="bike" size={13} color="var(--pc-fg-4)" />}
                        <span style={{ fontFamily: 'var(--pc-mono)', fontSize: 12, color: 'var(--pc-fg)', background: 'var(--pc-ink-raised)', border: '1px solid var(--pc-line-strong)', padding: '3px 10px', borderRadius: 6, letterSpacing: '0.06em' }}>
                          {car.plate}
                        </span>
                        <span style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)' }}>
                          {car.make} {car.model}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          </>
        )}

        {/* ── Active enrolment ──────────────────────────────────────────────── */}
        {record && record.status === 'active' && (
          <>
            {/* Enrolment summary card */}
            <section>
              <p style={sectionLabel}>YOUR PROGRAMME</p>
              <div style={{ background: 'var(--pc-card)', border: '1px solid var(--pc-line)', borderRadius: 'var(--pc-radius-md)', padding: 'var(--pc-space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--pc-space-4)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                  <div>
                    <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 16, fontWeight: 500, color: 'var(--pc-fg)', margin: 0 }}>
                      {record.societyName}
                    </p>
                    <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)', margin: '3px 0 0' }}>
                      {record.tower}
                    </p>
                  </div>
                  <span style={{ padding: '3px 10px', borderRadius: 999, background: 'color-mix(in srgb, var(--pc-sage) 15%, transparent)', border: '1px solid rgba(74,94,68,0.3)', fontFamily: 'var(--pc-mono)', fontSize: 9, color: 'var(--pc-sage-hi)', letterSpacing: '0.06em', whiteSpace: 'nowrap' }}>
                    ACTIVE
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 'var(--pc-space-4)', paddingTop: 'var(--pc-space-3)', borderTop: '1px solid var(--pc-line)' }}>
                  {[
                    { label: 'Cleaning days', val: preferredDays.length ? DAY_ORDER.filter(d => preferredDays.includes(d)).map(d => DAY_LABELS[d]).join(', ') : '—' },
                    { label: 'Your slot',     val: formatTime(activeTime) },
                    { label: 'Monthly fee',   val: `₹${record.monthlyFee.toLocaleString('en-IN')}` },
                  ].map(({ label, val }) => (
                    <div key={label}>
                      <p style={metaLabel}>{label}</p>
                      <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg)', margin: '4px 0 0', fontWeight: 500 }}>{val}</p>
                    </div>
                  ))}
                </div>

                <div style={{ paddingTop: 'var(--pc-space-3)', borderTop: '1px solid var(--pc-line)' }}>
                  <p style={{ ...metaLabel, marginBottom: 10 }}>Registered cars</p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {record.cars.map((car, i) => (
                      <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                        {car.category === 'two-wheeler' && <Icon name="bike" size={13} color="var(--pc-fg-4)" />}
                        <span style={{ fontFamily: 'var(--pc-mono)', fontSize: 12, color: 'var(--pc-fg)', background: 'var(--pc-ink-raised)', border: '1px solid var(--pc-line-strong)', padding: '4px 10px', borderRadius: 6, letterSpacing: '0.06em' }}>
                          {car.plate}
                        </span>
                        <span style={{ fontFamily: 'var(--pc-sans)', fontSize: 13, color: 'var(--pc-fg-3)' }}>
                          {car.make} {car.model}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </section>

            {/* Today's status — green tick (done) locks editing; yellow (not yet
                cleaned) still allows skip/reschedule for today, same as any
                upcoming date below. */}
            <TodayStatusCard
              today={today}
              isSkippedToday={record.skipDates.some(d => isSameDay(d, new Date()))}
              isRescheduling={reschedulingDate === dateKey(new Date())}
              hasReschedule={!!getRescheduledForDate(new Date())}
              effectiveTime={today.preferredTime ?? getEffectiveTime(new Date())}
              saving={saving}
              onToggleReschedule={() => setReschedulingDate(prev => prev === dateKey(new Date()) ? null : dateKey(new Date()))}
              onToggleSkip={() => toggleSkip(new Date())}
              onPickTime={hour => toggleReschedule(new Date(), hour)}
              onResetReschedule={() => clearReschedule(new Date())}
            />

            {/* Upcoming sessions */}
            {upcomingDates.length > 0 && (
              <section>
                <p style={sectionLabel}>UPCOMING CLEANINGS</p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {upcomingDates.map((date, i) => {
                    const isSkipped = record.skipDates.some(d => isSameDay(d, date));
                    const rescheduled = getRescheduledForDate(date);
                    const effectiveTime = getEffectiveTime(date);
                    const isRescheduling = reschedulingDate === dateKey(date);
                    return (
                      <div key={i}>
                        <div style={{
                          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                          padding: 'var(--pc-space-4) var(--pc-space-5)',
                          background: isSkipped ? 'var(--pc-ink-raised)' : 'var(--pc-card)',
                          border: `1px solid ${isSkipped ? 'var(--pc-line-faint)' : rescheduled ? 'var(--pc-warning)' : 'var(--pc-line)'}`,
                          borderRadius: 'var(--pc-radius-sm)',
                          opacity: isSkipped ? 0.65 : 1,
                          transition: 'opacity 0.15s ease, background 0.15s ease',
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                            <span style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, color: isSkipped ? 'var(--pc-fg-4)' : 'var(--pc-fg)', textDecoration: isSkipped ? 'line-through' : 'none' }}>
                              {formatDateShort(date)}
                            </span>
                            <span style={{
                              fontFamily: 'var(--pc-mono)', fontSize: 11,
                              color: rescheduled ? 'var(--pc-warning)' : 'var(--pc-fg-4)',
                              textDecoration: rescheduled ? 'line-through' : 'none',
                              marginRight: rescheduled ? 4 : 0,
                            }}>
                              {formatTime(activeTime)}
                            </span>
                            {rescheduled && (
                              <span style={{ fontFamily: 'var(--pc-mono)', fontSize: 11, color: 'var(--pc-warning)' }}>
                                → {formatTime(effectiveTime)}
                              </span>
                            )}
                            {isSkipped && (
                              <span style={{ fontFamily: 'var(--pc-mono)', fontSize: 9, letterSpacing: '0.08em', color: 'var(--pc-fg-4)', textTransform: 'uppercase' }}>
                                Skipped
                              </span>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => setReschedulingDate(isRescheduling ? null : dateKey(date))}
                              style={{
                                padding: '5px 12px', borderRadius: 999,
                                border: '1px solid var(--pc-info)',
                                background: isRescheduling ? 'var(--pc-info)' : 'transparent',
                                cursor: saving ? 'not-allowed' : 'pointer',
                                fontFamily: 'var(--pc-sans)', fontSize: 12,
                                color: isRescheduling ? 'white' : 'var(--pc-info)',
                                opacity: saving ? 0.5 : 1,
                              }}
                            >
                              {rescheduled ? 'Time' : 'Time'}
                            </button>
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => toggleSkip(date)}
                              style={{
                                padding: '5px 14px', borderRadius: 999,
                                border: '1px solid currentColor', background: 'transparent',
                                cursor: saving ? 'not-allowed' : 'pointer',
                                fontFamily: 'var(--pc-sans)', fontSize: 12,
                                color: isSkipped ? 'var(--pc-sage-hi)' : 'var(--pc-fg-3)',
                                opacity: saving ? 0.5 : 1,
                                transition: 'color 0.15s ease',
                              }}
                            >
                              {isSkipped ? 'Undo' : 'Skip'}
                            </button>
                          </div>
                        </div>
                        {isRescheduling && (
                          <div style={{
                            marginTop: 6, padding: 'var(--pc-space-4) var(--pc-space-5)',
                            background: 'var(--pc-ink-raised)',
                            border: '1px solid var(--pc-line)',
                            borderRadius: 'var(--pc-radius-sm)',
                          }}>
                            <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 9.5, color: 'var(--pc-fg-4)', margin: '0 0 10px', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                              Change time for {formatDateShort(date)}
                            </p>
                            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                              {TIME_OPTIONS.filter(opt => opt.value !== effectiveTime).map(opt => (
                                <button
                                  key={opt.value}
                                  type="button"
                                  onClick={() => toggleReschedule(date, opt.value)}
                                  style={{
                                    padding: '8px 14px', borderRadius: 6,
                                    background: 'var(--pc-card)',
                                    border: '1px solid var(--pc-line)',
                                    fontFamily: 'var(--pc-sans)', fontSize: 12,
                                    color: 'var(--pc-fg-2)',
                                    cursor: 'pointer',
                                  }}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                              {rescheduled && (
                                <button
                                  type="button"
                                  onClick={() => clearReschedule(date)}
                                  style={{
                                    padding: '5px 12px', borderRadius: 6,
                                    background: 'transparent',
                                    border: '1px solid var(--pc-danger)',
                                    fontFamily: 'var(--pc-sans)', fontSize: 11,
                                    color: 'var(--pc-danger)',
                                    cursor: 'pointer',
                                  }}
                                >
                                  Reset to default
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setReschedulingDate(null)}
                                style={{
                                  padding: '5px 12px', borderRadius: 6,
                                  background: 'transparent',
                                  border: '1px solid var(--pc-line)',
                                  fontFamily: 'var(--pc-sans)', fontSize: 11,
                                  color: 'var(--pc-fg-3)',
                                  cursor: 'pointer',
                                }}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Cleaning day preference */}
            <CleaningDaysSection
              allowedDays={allowedDays}
              activeDays={preferredDays}
              saving={saving}
              onSave={savePreferredDays}
            />

            {/* Cleaning time preference */}
            <TimePreferenceSection
              activeTime={activeTime}
              saving={saving}
              onSelect={savePermanentTime}
            />
          </>
        )}

        {/* ── Cleaning history (shown for active + pending if there are logs) ── */}
        {logs.length > 0 && (
          <section>
            <p style={sectionLabel}>RECENT CLEANINGS</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {logs.map(log => (
                <div key={log.id} style={{
                  padding: 'var(--pc-space-4) var(--pc-space-5)',
                  background: 'var(--pc-card)', border: '1px solid var(--pc-line)',
                  borderRadius: 'var(--pc-radius-sm)',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, color: 'var(--pc-fg)', margin: 0 }}>
                        {formatDateShort(log.cleanedAt)}
                      </p>
                      <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 12, color: 'var(--pc-fg-4)', margin: '3px 0 0' }}>
                        {log.vehicleRegistration} · cleaned by {log.workerName}
                      </p>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <p style={{ fontFamily: 'var(--pc-sans)', fontSize: 14, color: 'var(--pc-fg)', margin: 0, fontWeight: 500 }}>
                        ₹{log.servicePrice.toLocaleString('en-IN')}
                      </p>
                      <p style={{ fontFamily: 'var(--pc-mono)', fontSize: 9.5, color: 'var(--pc-fg-4)', margin: '3px 0 0', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                        {log.serviceType}
                      </p>
                    </div>
                  </div>

                  {/* Rate this clean — writes once, folded into the worker's running average */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--pc-line)' }}>
                    <span style={{ fontFamily: 'var(--pc-mono)', fontSize: 10, color: 'var(--pc-fg-4)', textTransform: 'uppercase', letterSpacing: '0.06em', marginRight: 6 }}>
                      {log.rating ? 'Your rating' : 'Rate this clean'}
                    </span>
                    {[1, 2, 3, 4, 5].map(n => (
                      <button
                        key={n}
                        type="button"
                        disabled={!!log.rating || ratingLogId === log.id}
                        onClick={() => rateLog(log.id, n)}
                        aria-label={`Rate ${n} star${n === 1 ? '' : 's'}`}
                        style={{
                          background: 'none', border: 'none', padding: 2,
                          cursor: log.rating ? 'default' : 'pointer', lineHeight: 0,
                        }}
                      >
                        <Icon
                          name="star"
                          size={15}
                          color={log.rating && n <= log.rating ? 'var(--pc-fg)' : 'var(--pc-fg-4)'}
                          style={log.rating && n <= log.rating ? { fill: 'var(--pc-fg)' } : undefined}
                        />
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

      </main>

      <Footer />
    </div>
  );
}
