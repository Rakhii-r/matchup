import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { authRepository } from '@features/auth/data/authRepository';
import { spacing, type AppColors } from '@shared/theme';
import { useTheme } from '@shared/theme/ThemeContext';
import { AppLogo } from '@shared/ui/AppLogo';
import { AppText } from '@shared/ui/AppText';
import { Button } from '@shared/ui/Button';
import { Screen } from '@shared/ui/Screen';
import { TextField } from '@shared/ui/TextField';

/**
 * Venue owner login: the email + password the SIXFOUR 24 admin gave them
 * (like Playo Partner). Players never use this; they sign in with phone OTP.
 * After sign-in the route guard sends owner accounts to /partner.
 */
export default function OwnerLoginScreen(): React.ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSignIn = async (): Promise<void> => {
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      await authRepository.signInWithEmail(email, password);
    } catch (e) {
      const raw = (e as { cause?: { message?: string } }).cause?.message ?? '';
      setError(
        /invalid login/i.test(raw)
          ? 'Wrong email or password.'
          : (e as Error).message || 'Could not sign in. Try again.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <Screen scroll>
      <View style={styles.logo}>
        <AppLogo variant="icon" width={72} />
      </View>
      <AppText variant="heading" center>
        Venue owner login
      </AppText>
      <AppText muted center style={{ marginBottom: spacing.lg }}>
        Use the email and password the SIXFOUR 24 team gave you.
      </AppText>

      <TextField
        label="Email"
        value={email}
        onChangeText={setEmail}
        placeholder="owner@example.com"
        keyboardType="email-address"
      />
      <TextField
        label="Password"
        value={password}
        onChangeText={setPassword}
        placeholder="Password"
        secureTextEntry
      />
      {error ? (
        <AppText color={colors.danger} style={{ marginBottom: spacing.sm }}>
          {error}
        </AppText>
      ) : null}
      <Button label="Log in" onPress={() => void onSignIn()} loading={loading} />
      <View style={{ marginTop: spacing.md }}>
        <Button label="I'm a player: use my phone" variant="secondary" onPress={() => router.back()} />
      </View>
    </Screen>
  );
}

const makeStyles = (_colors: AppColors) =>
  StyleSheet.create({
    logo: { alignItems: 'center', marginTop: spacing.xl, marginBottom: spacing.md },
  });
