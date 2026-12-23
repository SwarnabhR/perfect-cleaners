'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signOut as fbSignOut, setPersistence, browserLocalPersistence, type User } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db } from '@pc/firebase';

interface AuthCtx {
  user:        User | null;
  loading:     boolean;
  profileName: string;
  /** +91… from the sign-in token, else the number on the customer's profile
   *  (email and Google accounts have none in the token). '' until known. */
  phone:       string;
  signOut:     () => Promise<void>;
}

const Context = createContext<AuthCtx>({
  user:        null,
  loading:     true,
  profileName: '',
  phone:       '',
  signOut:     async () => {},
});

export function CustomerAuthProvider({ children }: { children: React.ReactNode }) {
  const [user,        setUser]        = useState<User | null>(null);
  const [loading,     setLoading]     = useState(true);
  const [profileName, setProfileName] = useState('');
  const [profilePhone, setProfilePhone] = useState('');

  useEffect(() => {
    let unsub: (() => void) | undefined;

    setPersistence(auth, browserLocalPersistence)
      .catch(err => console.error('[Auth] setPersistence failed:', err))
      .finally(() => {
        unsub = onAuthStateChanged(auth, u => {
          setUser(u);
          setLoading(false);
          if (!u) { setProfileName(''); setProfilePhone(''); }
        });
      });

    return () => unsub?.();
  }, []);

  // Live-sync the customer's display name and phone from Firestore
  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(doc(db, 'customers', user.uid), snap => {
      setProfileName(snap.exists() ? (snap.data().name ?? '') : '');
      setProfilePhone(snap.exists() ? (snap.data().phone ?? '') : '');
    });
    return unsub;
  }, [user?.uid]);

  return (
    <Context.Provider value={{ user, loading, profileName, phone: user?.phoneNumber ?? profilePhone, signOut: () => fbSignOut(auth) }}>
      {children}
    </Context.Provider>
  );
}

export const useCustomerAuth = () => useContext(Context);
