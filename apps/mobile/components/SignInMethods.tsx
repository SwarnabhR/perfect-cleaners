import { useState } from 'react';
import { View } from 'react-native';
import { spacing } from '@pc/tokens';
import { Btn, Card, Field, Meta, Mono } from './admin/kit';
import { showDialog } from './AppDialog';
import { useThemeColors } from '../theme';
import { adminPost } from '../lib/webApi';
import { useConnectivity } from '../lib/connectivity';
import {
  authErrorMessage, googleSignInAvailable, linkedGoogleEmail, linkGoogle, unlinkGoogle, USERNAME_HELP, USERNAME_RE,
} from '../lib/authFlow';

/** How a staff member signs in: their username, and the Gmail account linked to it. */
export default function SignInMethods({ username, onUsernameSaved }: {
  username?: string; onUsernameSaved?: (name: string) => void;
}) {
  const c = useThemeColors();
  const { isOnline } = useConnectivity();
  const [draft, setDraft] = useState<string | null>(null);
  const [google, setGoogle] = useState(linkedGoogleEmail);
  const [busy, setBusy] = useState<null | 'username' | 'google'>(null);
  const value = draft ?? username ?? '';
  const changed = value !== '' && value !== (username ?? '');

  function online() {
    if (isOnline) return true;
    showDialog('No internet', 'Changing how you sign in needs a connection. Try again when you are online.');
    return false;
  }

  async function saveUsername() {
    if (!USERNAME_RE.test(value)) { showDialog('Check username', USERNAME_HELP); return; }
    if (!online()) return;
    setBusy('username');
    try {
      const res = await adminPost<{ username: string }>('/api/auth/username', { username: value });
      setDraft(null);
      onUsernameSaved?.(res.username);
      showDialog('Username saved', `You can now sign in as ${res.username} with your password.`);
    } catch (err) {
      showDialog('Could not save username', authErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function link() {
    if (!online()) return;
    setBusy('google');
    try {
      if (!(await linkGoogle())) return;
      const email = linkedGoogleEmail();
      setGoogle(email);
      showDialog('Gmail linked', `Next time, tap Continue with Google and choose ${email ?? 'this account'}. Your username and password still work.`);
    } catch (err) {
      showDialog('Could not link Gmail', authErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  function confirmUnlink() {
    if (!online()) return;
    showDialog('Unlink Gmail', `${google} will no longer sign in to this account. Your username and password still work.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Unlink', style: 'destructive', onPress: async () => {
          setBusy('google');
          try {
            await unlinkGoogle();
            setGoogle(linkedGoogleEmail());
          } catch (err) {
            showDialog('Could not unlink Gmail', authErrorMessage(err));
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  }

  return (
    <Card style={{ gap: spacing[3] }}>
      <Mono>HOW YOU SIGN IN</Mono>
      <Field
        label="USERNAME"
        value={value}
        onChangeText={t => setDraft(t.toLowerCase().replace(/\s/g, ''))}
        placeholder="ravi.kumar"
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={20}
      />
      <View style={{ flexDirection: 'row' }}>
        <Btn label="Save username" onPress={saveUsername} disabled={!changed || busy !== null} busy={busy === 'username'} />
      </View>
      <Mono>GMAIL</Mono>
      <Meta color={google ? c.fg : undefined}>
        {google
          ? `Linked: ${google}`
          : googleSignInAvailable
            ? 'Link your Gmail to sign in with one tap, without typing your password.'
            : 'Gmail sign-in is not available in this version of the app yet.'}
      </Meta>
      {google || googleSignInAvailable ? (
        <View style={{ flexDirection: 'row' }}>
          <Btn
            variant="ghost"
            label={google ? 'Unlink Gmail' : 'Link Gmail'}
            onPress={google ? confirmUnlink : link}
            disabled={busy !== null}
            busy={busy === 'google'}
          />
        </View>
      ) : null}
    </Card>
  );
}
