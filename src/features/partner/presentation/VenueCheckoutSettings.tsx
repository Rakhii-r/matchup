import { useState } from 'react';
import { Alert, View } from 'react-native';
import { partnerRepository } from '@features/partner/data/partnerRepository';
import { AppText } from '@shared/ui/AppText';
import { Button } from '@shared/ui/Button';
import { TextField } from '@shared/ui/TextField';

export function VenueCheckoutSettings({ venueId }: { venueId: string }) {
  const [open, setOpen] = useState(false);
  const [price, setPrice] = useState('');
  const [rate, setRate] = useState('');
  const [court, setCourt] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    if (
      !/^\d+$/.test(price) ||
      +price < 1 ||
      !/^\d+(\.\d{1,2})?$/.test(rate) ||
      +rate > 50
    ) {
      Alert.alert('Enter a valid hourly price and a commission between 0 and 50%.');
      return;
    }
    setBusy(true);
    try {
      await partnerRepository.configureCheckout(venueId, +price, Math.round(+rate * 100));
      Alert.alert('Saved', 'Players can now pay online (half or full) at this venue.');
    } catch (e) {
      Alert.alert('Could not save', (e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function provision() {
    if (!/^\d+$/.test(court) || +court < 1) {
      Alert.alert('Enter a court number');
      return;
    }
    setBusy(true);
    try {
      setToken(await partnerRepository.provisionController(venueId, +court));
    } catch (e) {
      Alert.alert('Could not provision controller', (e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={{ gap: 6 }}>
      <Button
        variant="secondary"
        label={open ? 'Close price and device setup' : 'Online price, commission and devices'}
        onPress={() => {
          setOpen(!open);
          setToken('');
        }}
      />
      {open && (
        <>
          <TextField
            label="Hourly price (₹)"
            value={price}
            onChangeText={setPrice}
            keyboardType="numeric"
          />
          <TextField
            label="SIXFOUR 24 commission (%, max 50)"
            value={rate}
            onChangeText={setRate}
            keyboardType="decimal-pad"
          />
          <AppText muted variant="caption">
            Players pay into the SIXFOUR 24 Razorpay account. Pay the venue weekly from Admin →
            Settlements.
          </AppText>
          <Button label="Save checkout settings" onPress={() => void save()} loading={busy} />
          <TextField
            label="Court number for keypad setup"
            value={court}
            onChangeText={setCourt}
            keyboardType="numeric"
          />
          <Button
            label="Provision court controller"
            variant="secondary"
            disabled={busy}
            onPress={() =>
              Alert.alert(
                'Issue a device credential?',
                'This replaces any existing keypad credential for this court.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Issue credential', onPress: () => void provision() },
                ],
              )
            }
          />
          {token && (
            <>
              <AppText>Copy this credential to the controller during setup.</AppText>
              <TextField
                label="Device credential"
                value={token}
                editable={false}
                onChangeText={() => {}}
              />
            </>
          )}
        </>
      )}
    </View>
  );
}
