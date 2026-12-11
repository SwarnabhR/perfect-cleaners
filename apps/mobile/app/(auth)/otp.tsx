import { useEffect, useState, useRef } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet } from 'react-native';
import { showDialog } from '../../components/AppDialog';
import { useLocalSearchParams, useRouter } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import auth from '@react-native-firebase/auth';
import { getPendingConfirmation, setPendingConfirmation } from '../../auth-state';
import { spacing, radii } from '@pc/tokens';
import { useThemeColors } from '../../theme';
import { useSharedStyles } from '../../theme/sharedStyles';
import AuthScreenShell from '../../components/AuthScreenShell';
import BackButton from '../../components/BackButton';
import { cacheRole, resolveRole } from '../../lib/role';

const OTP_LEN = 6;

export default function OTPScreen() {
  const { phone, verificationId } = useLocalSearchParams<{ phone: string; verificationId: string }>();
  const [digits,  setDigits]  = useState<string[]>(Array(OTP_LEN).fill(''));
  const [loading, setLoading] = useState(false);
  const refs    = useRef<(TextInput | null)[]>(Array(OTP_LEN).fill(null));
  const router  = useRouter();
  const c       = useThemeColors();
  const ss      = useSharedStyles();
  const complete = digits.every(Boolean);

  function handleDigit(val: string, idx: number) {
    const all = val.replace(/\D/g, '');
    // SMS autofill or a paste drops the whole code into one box: spread it out.
    if (all.length > 1) {
      const next = [...digits];
      all.slice(0, OTP_LEN - idx).split('').forEach((d, i) => { next[idx + i] = d; });
      setDigits(next);
      refs.current[Math.min(idx + all.length, OTP_LEN - 1)]?.focus();
      return;
    }
    const d = all.slice(-1);
    const next = [...digits];
    next[idx] = d;
    setDigits(next);
    if (d && idx < OTP_LEN - 1) refs.current[idx + 1]?.focus();
  }

  // One way in for everyone: the role comes from the signed-in uid —
  // admins/{uid} → admin, workers/{uid} → worker, otherwise customer.
  const routed = useRef(false);
  async function routeSignedIn(uid: string) {
    if (routed.current) return;
    routed.current = true;
    const staffRole = await resolveRole(uid);
    if (staffRole !== 'customer') {
      await cacheRole(staffRole);
      router.replace(staffRole === 'admin' ? '/(admin)/(tabs)' : '/(worker)/(tabs)');
      return;
    }
    const existing = await AsyncStorage.getItem('@pc/onboarding');
    await AsyncStorage.setItem('@pc/role', 'customer');
    router.replace(existing ? '/(customer)/' : '/(onboarding)/name');
  }

  // Android can verify the number by itself (it reads the SMS, or Play
  // services confirms the SIM): the user is then signed in without typing
  // anything and confirm() is never needed.
  useEffect(() => auth().onAuthStateChanged(user => {
    if (user?.phoneNumber && user.phoneNumber.endsWith(phone ?? '')) {
      void routeSignedIn(user.uid).catch(() => { routed.current = false; });
    }
  }), [phone]); // eslint-disable-line react-hooks/exhaustive-deps

  // Verify as soon as the last digit lands (typed or autofilled).
  useEffect(() => {
    if (digits.every(Boolean)) void handleVerify();
  }, [digits]); // eslint-disable-line react-hooks/exhaustive-deps

  function handleBackspace(idx: number) {
    if (!digits[idx] && idx > 0) {
      const next = [...digits];
      next[idx - 1] = '';
      setDigits(next);
      refs.current[idx - 1]?.focus();
    }
  }

  async function handleResend() {
    if (loading || !phone) return;
    try {
      const confirmation = await auth().signInWithPhoneNumber(`+91${phone}`);
      setPendingConfirmation(confirmation);
      setDigits(Array(OTP_LEN).fill(''));
      showDialog('Code Sent', 'A new code has been sent to your number.');
    } catch (err: any) {
      showDialog('Error', err?.message ?? 'Failed to resend. Please go back and try again.');
    }
  }

  async function handleVerify() {
    if (!complete || loading || !verificationId) return;
    setLoading(true);
    try {
      const code = digits.join('');
      const conf = getPendingConfirmation();
      if (!conf || conf.verificationId !== verificationId) {
        throw new Error('Session expired. Please go back and request a new code.');
      }
      // Already signed in by Android's automatic verification: nothing to confirm.
      if (!auth().currentUser) await conf.confirm(code);

      // Use uid from the now-confirmed auth session
      const uid = auth().currentUser?.uid;
      if (!uid) throw new Error('Phone verification did not create a signed-in session. Please try again.');
      await routeSignedIn(uid);
    } catch (err: any) {
      routed.current = false;
      showDialog('Verification Failed', err?.message || 'Invalid code. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthScreenShell>
      <BackButton />

      <View style={s.header}>
        <Text style={ss.onboardingTitle}>Verify Phone</Text>
        <Text style={ss.subtitle}>6-digit code sent to +91 {phone}</Text>
      </View>

      <View style={s.otpRow}>
        {digits.map((d, i) => (
          <TextInput
            key={i}
            ref={el => { refs.current[i] = el; }}
            style={[
              s.box,
              { backgroundColor: c.card, borderColor: d ? c.sageHi : c.line, color: c.fg },
            ]}
            value={d}
            onChangeText={val => handleDigit(val, i)}
            onKeyPress={({ nativeEvent }) => {
              if (nativeEvent.key === 'Backspace') handleBackspace(i);
            }}
            keyboardType="number-pad"
            // The first box takes the whole code from SMS autofill / paste.
            maxLength={i === 0 ? OTP_LEN : 1}
            selectTextOnFocus
            textAlign="center"
            autoComplete={i === 0 ? 'sms-otp' : 'off'}
            textContentType={i === 0 ? 'oneTimeCode' : 'none'}
            importantForAutofill={i === 0 ? 'yes' : 'no'}
            autoFocus={i === 0}
          />
        ))}
      </View>

      <TouchableOpacity
        style={[ss.primaryBtn, (!complete || loading) && ss.primaryBtnOff]}
        onPress={handleVerify}
        activeOpacity={0.8}
        disabled={!complete || loading}
      >
        <Text style={ss.primaryBtnText}>{loading ? 'Verifying...' : 'Verify & Continue'}</Text>
      </TouchableOpacity>

      <TouchableOpacity style={s.resend} onPress={handleResend} activeOpacity={0.7}>
        <Text style={ss.subtitle}>Didn’t receive a code? Resend</Text>
      </TouchableOpacity>
    </AuthScreenShell>
  );
}

// ─── Module-level StyleSheet ─────────────────────────────────────────────────
const s = StyleSheet.create({
  header: { gap: 8 },
  otpRow: { flexDirection: 'row', gap: spacing[2] },
  box:    { flex: 1, height: 56, borderWidth: 1, borderRadius: radii.sm, fontFamily: 'JetBrains Mono', fontSize: 20 },
  resend: { alignItems: 'center' },
});
