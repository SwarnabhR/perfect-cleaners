import { useRef, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet, ActivityIndicator,
} from 'react-native';
import { useRouter } from 'expo-router';
import auth from '@react-native-firebase/auth';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Eye, EyeOff } from 'lucide-react-native';
import { spacing, radii, typography } from '@pc/tokens';
import { showDialog } from '../../components/AppDialog';
import { useThemeColors } from '../../theme';
import { useSharedStyles } from '../../theme/sharedStyles';
import AuthScreenShell from '../../components/AuthScreenShell';
import BrandLogo from '../../components/BrandLogo';
import {
  MIN_PASSWORD_LENGTH, authErrorMessage, discardNewGoogleAccount, routeAfterSignIn, sendPasswordReset,
  signInWithGoogle, signInWithPassword, signUpWithEmail,
} from '../../lib/authFlow';

const DEMO_PROFILE = JSON.stringify({
  name: 'Aarav Mehta',
  car: { make: 'BMW', model: '3 Series', plate: 'DL 4C AB 1234', color: 'Mineral Grey' },
  address: { line1: 'B-204, Kavi Nagar', area: 'Indirapuram', city: 'Ghaziabad' },
});

type Mode = 'signin' | 'signup';
type Busy = null | 'password' | 'google' | 'reset';

export default function LoginScreen() {
  const [mode,       setMode]       = useState<Mode>('signin');
  const [identifier, setIdentifier] = useState('');
  const [password,   setPassword]   = useState('');
  const [confirm,    setConfirm]    = useState('');
  const [showPass,   setShowPass]   = useState(false);
  const [busy,       setBusy]       = useState<Busy>(null);
  const passwordRef = useRef<TextInput>(null);
  const confirmRef  = useRef<TextInput>(null);
  const router = useRouter();
  const c  = useThemeColors();
  const ss = useSharedStyles();

  const signup = mode === 'signup';
  const ready = signup
    ? identifier.includes('@') && password.length >= MIN_PASSWORD_LENGTH && confirm.length > 0
    : identifier.trim().length > 0 && password.length > 0;

  async function finish() {
    const uid = auth().currentUser?.uid;
    if (!uid) throw new Error('Sign-in did not complete. Please try again.');
    await routeAfterSignIn(uid);
  }

  async function handleSubmit() {
    if (!ready || busy) return;
    if (signup && password !== confirm) { showDialog('Passwords differ', 'The two passwords do not match.'); return; }
    setBusy('password');
    try {
      if (signup) await signUpWithEmail(identifier, password);
      else await signInWithPassword(identifier, password);
      await finish();
    } catch (err) {
      showDialog(signup ? 'Could not create account' : 'Sign-in failed', authErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleGoogle() {
    if (busy) return;
    setBusy('google');
    try {
      const result = await signInWithGoogle();
      if (result === 'existing') await finish();
      if (result === 'new') askNewGoogleAccount();
    } catch (err) {
      showDialog('Google sign-in failed', authErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  // Staff who have not linked their Gmail yet would otherwise land in an empty
  // customer account, with no hint why their work is missing.
  function askNewGoogleAccount() {
    const run = (task: () => Promise<void>) => async () => {
      setBusy('google');
      try { await task(); }
      catch (err) { showDialog('Google sign-in failed', authErrorMessage(err)); }
      finally { setBusy(null); }
    };
    showDialog(
      'Gmail not linked yet',
      'Staff: sign in with your username and password, then link this Gmail from your profile. Customers can create a new account with it.',
      [
        { text: 'Use username', style: 'cancel', onPress: run(discardNewGoogleAccount) },
        { text: 'New account', onPress: run(finish) },
      ],
    );
  }

  async function handleForgot() {
    if (busy) return;
    if (!identifier.trim()) {
      showDialog('Forgot password', 'Enter your email above, then tap Forgot password again. Staff: ask your manager to reset it.');
      return;
    }
    setBusy('reset');
    try {
      await sendPasswordReset(identifier);
      showDialog('Check your email', `If an account exists for ${identifier.trim()}, a reset link is on its way.`);
    } catch (err) {
      showDialog('Forgot password', authErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  function switchMode() {
    setMode(m => (m === 'signin' ? 'signup' : 'signin'));
    setPassword(''); setConfirm('');
  }

  async function devEnter(role: 'customer' | 'worker') {
    await AsyncStorage.setItem('@pc/onboarding', DEMO_PROFILE);
    router.replace(role === 'customer' ? '/(customer)/' : '/(worker)/');
  }

  return (
    <AuthScreenShell contentStyle={{ justifyContent: 'center', gap: 40 }}>
      <View style={s.logoArea}>
        <BrandLogo size="lg" tagline="Premium Car Care · Delhi NCR" />
      </View>

      <View style={s.form}>
        <Text style={ss.fieldLabel}>{signup ? 'EMAIL' : 'USERNAME, PHONE OR EMAIL'}</Text>
        <TextInput
          style={[ss.formInput, s.input]}
          value={identifier}
          onChangeText={setIdentifier}
          placeholder={signup ? 'you@example.com' : 'Username or 98765 43210'}
          placeholderTextColor={c.fg4}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete={signup ? 'email' : 'username'}
          textContentType={signup ? 'emailAddress' : 'username'}
          returnKeyType="next"
          onSubmitEditing={() => passwordRef.current?.focus()}
          editable={!busy}
        />

        <Text style={[ss.fieldLabel, s.labelGap]}>PASSWORD</Text>
        <View>
          <TextInput
            ref={passwordRef}
            style={[ss.formInput, s.input, s.passwordInput]}
            value={password}
            onChangeText={setPassword}
            placeholder={signup ? `At least ${MIN_PASSWORD_LENGTH} characters` : 'Password'}
            placeholderTextColor={c.fg4}
            secureTextEntry={!showPass}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete={signup ? 'new-password' : 'current-password'}
            textContentType={signup ? 'newPassword' : 'password'}
            returnKeyType={signup ? 'next' : 'done'}
            onSubmitEditing={() => (signup ? confirmRef.current?.focus() : void handleSubmit())}
            editable={!busy}
          />
          <TouchableOpacity
            style={s.eye}
            onPress={() => setShowPass(v => !v)}
            accessibilityLabel={showPass ? 'Hide password' : 'Show password'}
          >
            {showPass
              ? <EyeOff size={18} color={c.fg3} strokeWidth={1.5} />
              : <Eye size={18} color={c.fg3} strokeWidth={1.5} />}
          </TouchableOpacity>
        </View>

        {signup ? (
          <>
            <Text style={[ss.fieldLabel, s.labelGap]}>CONFIRM PASSWORD</Text>
            <TextInput
              ref={confirmRef}
              style={[ss.formInput, s.input]}
              value={confirm}
              onChangeText={setConfirm}
              placeholder="Repeat password"
              placeholderTextColor={c.fg4}
              secureTextEntry={!showPass}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="new-password"
              textContentType="newPassword"
              returnKeyType="done"
              onSubmitEditing={() => void handleSubmit()}
              editable={!busy}
            />
          </>
        ) : (
          <TouchableOpacity style={s.forgot} onPress={handleForgot} disabled={Boolean(busy)}>
            <Text style={[s.linkText, { color: c.fg3 }]}>{busy === 'reset' ? 'Sending…' : 'Forgot password?'}</Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={[ss.primaryBtn, s.primary, (!ready || Boolean(busy)) && ss.primaryBtnOff]}
          onPress={handleSubmit}
          activeOpacity={0.8}
          disabled={!ready || Boolean(busy)}
        >
          {busy === 'password'
            ? <ActivityIndicator color={c.ink} />
            : <Text style={ss.primaryBtnText}>{signup ? 'CREATE ACCOUNT' : 'SIGN IN'}</Text>}
        </TouchableOpacity>

        <View style={s.dividerRow}>
          <View style={[s.dividerLine, { backgroundColor: c.line }]} />
          <Text style={[s.dividerText, { color: c.fg4 }]}>OR</Text>
          <View style={[s.dividerLine, { backgroundColor: c.line }]} />
        </View>

        <TouchableOpacity
          style={[ss.ghostBtn, s.google, Boolean(busy) && s.dim]}
          onPress={handleGoogle}
          activeOpacity={0.8}
          disabled={Boolean(busy)}
        >
          {busy === 'google'
            ? <ActivityIndicator color={c.fg} />
            : <Text style={[ss.ghostBtnText, { color: c.fg }]}>CONTINUE WITH GOOGLE</Text>}
        </TouchableOpacity>

        <TouchableOpacity style={s.switch} onPress={switchMode} disabled={Boolean(busy)}>
          <Text style={[s.linkText, { color: c.fg3 }]}>
            {signup ? 'Already have an account? ' : 'New here? '}
            <Text style={{ color: c.fg, fontFamily: typography.sansMedium }}>{signup ? 'Sign in' : 'Create an account'}</Text>
          </Text>
        </TouchableOpacity>

        {!signup ? (
          <Text style={[s.disclaimer, { color: c.fg4 }]}>
            Staff: sign in with your username or phone number and the password your manager set.
          </Text>
        ) : null}

        <Text style={[s.disclaimer, { color: c.fg4 }]}>
          By continuing you agree to our Terms of Service and Privacy Policy.
        </Text>
      </View>

      {__DEV__ && (
        <View style={s.devPanel}>
          <Text style={s.devLabel}>DEV SHORTCUTS</Text>
          <View style={s.devRow}>
            <TouchableOpacity style={s.devBtn} onPress={() => devEnter('customer')} activeOpacity={0.75}>
              <Text style={s.devBtnText}>→ Customer App</Text>
            </TouchableOpacity>
            <TouchableOpacity style={s.devBtn} onPress={() => devEnter('worker')} activeOpacity={0.75}>
              <Text style={s.devBtnText}>→ Worker App</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
    </AuthScreenShell>
  );
}

// ─── Module-level StyleSheet ─────────────────────────────────────────────────
const s = StyleSheet.create({
  logoArea:      { alignItems: 'center', gap: spacing[2] },
  form:          { gap: spacing[2] },
  input:         { height: 48 },
  passwordInput: { paddingRight: 48 },
  labelGap:      { marginTop: spacing[2] },
  eye:           { position: 'absolute', right: 0, top: 0, bottom: 0, width: 48, alignItems: 'center', justifyContent: 'center' },
  forgot:        { alignSelf: 'flex-end', minHeight: 44, justifyContent: 'center' },
  primary:       { marginTop: spacing[2], minHeight: 52, justifyContent: 'center' },
  dividerRow:    { flexDirection: 'row', alignItems: 'center', gap: spacing[3], marginVertical: spacing[2] },
  dividerLine:   { flex: 1, height: 1 },
  dividerText:   { fontFamily: typography.mono, fontSize: 10, letterSpacing: 1.2 },
  google:        { minHeight: 52 },
  dim:           { opacity: 0.5 },
  switch:        { alignItems: 'center', minHeight: 44, justifyContent: 'center' },
  linkText:      { fontFamily: typography.sans, fontSize: 13 },
  disclaimer:    { fontFamily: typography.sans, fontSize: 11, textAlign: 'center', lineHeight: 16 },
  // DEV panel — hardcoded orange tones intentional (debug UI, not themed)
  devPanel:    { borderWidth: 1, borderColor: 'rgba(255,100,0,0.3)', borderRadius: radii.md, padding: spacing[4], gap: spacing[2], backgroundColor: 'rgba(255,80,0,0.05)' },
  devLabel:    { fontFamily: 'JetBrains Mono', fontSize: 9, color: 'rgba(255,120,0,0.6)', letterSpacing: 1.2, textTransform: 'uppercase' },
  devRow:      { flexDirection: 'row', gap: 8 },
  devBtn:      { flex: 1, paddingVertical: 10, borderRadius: radii.sm, alignItems: 'center', borderWidth: 1, borderColor: 'rgba(255,100,0,0.4)', backgroundColor: 'rgba(255,80,0,0.08)' },
  devBtnText:  { fontFamily: 'JetBrains Mono', fontSize: 11, color: 'rgba(255,140,0,0.85)', letterSpacing: 0.4 },
});
