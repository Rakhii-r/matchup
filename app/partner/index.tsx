import { useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Image, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { useAuthStore } from '@core/auth/authStore';
import { isVenueOwnerAccount } from '@core/auth/ownerAccount';
import { authRepository } from '@features/auth/data/authRepository';
import { OwnerDashboard } from '@features/partner/presentation/OwnerDashboard';
import type { PartnerVenue } from '@features/partner/domain/partnerSchema';
import { useMyPartnerVenues } from '@features/partner/presentation/usePartner';
import { radius, spacing, type AppColors } from '@shared/theme';
import { useTheme } from '@shared/theme/ThemeContext';
import { AppText } from '@shared/ui/AppText';
import { Button } from '@shared/ui/Button';
import { Screen } from '@shared/ui/Screen';
import { TextField } from '@shared/ui/TextField';

const STATUS_TEXT: Record<PartnerVenue['status'], string> = {
  approved: 'Live: players can see and book it',
  pending: 'Waiting for approval: hidden from players',
  hidden: 'Hidden by the SIXFOUR 24 team',
};

/** Venue Partner home: the venues the caller owns or staffs. */
export default function PartnerHomeScreen(): React.ReactNode {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const venues = useMyPartnerVenues();
  // Email owner logins have no tabs or Settings, so their account actions live here.
  const isOwnerAccount = useAuthStore((s) => isVenueOwnerAccount(s.session));
  const [selectedVenue, setSelectedVenue] = useState<string | null>(null);
  const owned = (venues.data ?? []).filter(v => v.role === 'owner');
  const activeVenue = owned.find(v => v.id === selectedVenue) ?? owned[0];
  const [newPassword, setNewPassword] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const savePassword = async (): Promise<void> => {
    if ((newPassword ?? '').length < 8) {
      Alert.alert('Password too short', 'Use at least 8 characters.');
      return;
    }
    setBusy(true);
    try {
      await authRepository.changePassword(newPassword ?? '');
      setNewPassword(null);
      Alert.alert('Password changed', 'Use the new password next time you log in.');
    } catch (e) {
      Alert.alert('Could not change password', (e as Error).message || 'Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const logOut = async (): Promise<void> => {
    try {
      await authRepository.signOut();
    } catch (e) {
      Alert.alert('Could not log out', (e as Error).message || 'Please try again.');
    }
  };

  return (
    <Screen scroll>
      {activeVenue && <View style={{gap:spacing.sm,marginBottom:spacing.lg}}>
        {owned.length>1 && <View style={styles.card}>{owned.map(v=><Button key={v.id} label={v.name} variant={v.id===activeVenue.id?'primary':'secondary'} onPress={()=>setSelectedVenue(v.id)}/>)}</View>}
        <OwnerDashboard key={activeVenue.id} venue={activeVenue}/>
      </View>}
      {venues.isLoading ? (
        <ActivityIndicator color={colors.primary} />
      ) : venues.isError ? (
        <View style={{ gap: spacing.sm }}>
          <AppText color={colors.danger}>Could not load your venues.</AppText>
          <Button label="Try again" variant="secondary" onPress={() => void venues.refetch()} />
        </View>
      ) : (venues.data ?? []).length === 0 ? (
        <AppText muted>No venue is linked to your account. Ask the SIXFOUR 24 admin to add you as the owner.</AppText>
      ) : (
        (venues.data ?? []).map((v) => (
          <View key={v.id} style={styles.card}>
            {v.imageUrl ? <Image source={{ uri: v.imageUrl }} style={styles.photo} /> : null}
            <AppText variant="heading">{v.name}</AppText>
            {v.address ? <AppText muted variant="caption">{v.address}</AppText> : null}
            <AppText
              variant="caption"
              color={v.status === 'approved' ? colors.success : colors.warning}
            >
              {STATUS_TEXT[v.status]}
            </AppText>
            <AppText muted variant="caption">
              {v.courtsCount} {v.courtsCount === 1 ? 'court' : 'courts'} · {v.openTime}–{v.closeTime} ·{' '}
              {v.role === 'owner' ? 'Owner' : 'Staff'}
            </AppText>
            {v.role === 'owner' ? (
              <Button
                label="Edit venue details"
                variant="secondary"
                onPress={() => router.push(`/partner/${v.id}/edit` as never)}
              />
            ) : null}
          </View>
        ))
      )}

      {isOwnerAccount ? (
        <View style={{ gap: spacing.sm, marginTop: spacing.lg }}>
          <Button label="Court Lights" variant="secondary" onPress={() => router.push('/lights' as never)} />
          {newPassword === null ? (
            <Button label="Change password" variant="secondary" onPress={() => setNewPassword('')} />
          ) : (
            <View style={styles.card}>
              <TextField
                label="New password (at least 8 characters)"
                value={newPassword}
                onChangeText={setNewPassword}
                secureTextEntry
              />
              <Button label="Save password" loading={busy} onPress={() => void savePassword()} />
              <Button label="Cancel" variant="secondary" onPress={() => setNewPassword(null)} />
            </View>
          )}
          <Button label="Log out" variant="secondary" onPress={() => void logOut()} />
        </View>
      ) : null}
    </Screen>
  );
}

const makeStyles = (colors: AppColors) =>
  StyleSheet.create({
    card: {
      gap: spacing.xs,
      padding: spacing.md,
      marginBottom: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    photo: { width: '100%', aspectRatio: 16 / 9, borderRadius: radius.md, marginBottom: spacing.xs },
  });
