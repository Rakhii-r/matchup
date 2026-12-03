import { useState, type ReactNode } from 'react';
import { Pressable, View, TextInput, type KeyboardTypeOptions } from 'react-native';

import { radius, spacing, typography } from '@shared/theme';
import { useTheme } from '@shared/theme/ThemeContext';
import { AppText } from '@shared/ui/AppText';
import { IconEye, IconEyeOff } from '@shared/ui/icons';

interface TextFieldProps {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  keyboardType?: KeyboardTypeOptions;
  autoFocus?: boolean;
  maxLength?: number;
  error?: string;
  editable?: boolean;
  secureTextEntry?: boolean;
}

export function TextField({
  label,
  value,
  onChangeText,
  placeholder,
  keyboardType = 'default',
  autoFocus = false,
  maxLength,
  error,
  editable = true,
  secureTextEntry = false,
}: TextFieldProps): ReactNode {
  const { colors } = useTheme();
  // Password fields get an eye button to show or hide what was typed.
  const [revealed, setRevealed] = useState(false);

  return (
    <View style={{ gap: spacing.xs, marginBottom: spacing.md }}>
      <AppText variant="label" muted>
        {label}
      </AppText>
      <View style={{ justifyContent: 'center' }}>
        <TextInput
          style={{
            borderWidth: 1,
            borderColor: error ? colors.danger : colors.border,
            borderRadius: radius.md,
            paddingHorizontal: spacing.md,
            minHeight: 50,
            fontSize: typography.body.fontSize,
            color: colors.text,
            backgroundColor: colors.surface,
            paddingRight: secureTextEntry ? 48 : spacing.md,
          }}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={colors.textMuted}
          keyboardType={keyboardType}
          autoFocus={autoFocus}
          maxLength={maxLength}
          editable={editable}
          secureTextEntry={secureTextEntry && !revealed}
          autoCapitalize="none"
        />
        {secureTextEntry ? (
          <Pressable
            onPress={() => setRevealed(!revealed)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={revealed ? 'Hide password' : 'Show password'}
            style={{ position: 'absolute', right: spacing.md }}
          >
            {revealed ? (
              <IconEyeOff size={20} color={colors.textMuted} />
            ) : (
              <IconEye size={20} color={colors.textMuted} />
            )}
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <AppText variant="caption" color={colors.danger}>
          {error}
        </AppText>
      ) : null}
    </View>
  );
}
