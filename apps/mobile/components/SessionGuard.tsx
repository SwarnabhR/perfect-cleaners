import { useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import auth from '@react-native-firebase/auth';
import { useRouter } from 'expo-router';
import { isSigningOut } from '../lib/authFlow';
import { KEY_ONBOARDING, KEY_ROLE, KEY_ROLES } from '../lib/role';
import { showDialog } from './AppDialog';

/**
 * Sends someone whose session was ended while the app was open (an admin reset
 * their password or disabled the account) to the login screen. Without it they
 * stayed on their work screen with every tap piling up unsent.
 */
export default function SessionGuard() {
  const router = useRouter();

  useEffect(() => {
    let wasSignedIn = false;
    return auth().onAuthStateChanged(user => {
      const ended = wasSignedIn && !user && !isSigningOut();
      wasSignedIn = Boolean(user);
      if (!ended) return;
      void AsyncStorage.multiRemove([KEY_ROLE, KEY_ROLES, KEY_ONBOARDING]).finally(() => {
        router.replace('/(auth)/login');
        showDialog(
          'Please sign in again · फिर से लॉगिन करें',
          'Your sign-in has ended. If your password was changed, ask your manager for the new one. Work you already marked is kept on this phone.',
        );
      });
    });
  }, [router]);

  return null;
}
