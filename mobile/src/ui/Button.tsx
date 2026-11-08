import { ActivityIndicator, Pressable, Text } from 'react-native';

import { styles } from './styles';

type Props = {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'danger' | 'secondary';
  busy?: boolean;
  disabled?: boolean;
};

export function Button({ label, onPress, variant = 'primary', busy = false, disabled = false }: Props) {
  const inactive = busy || disabled;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: inactive, busy }}
      disabled={inactive}
      onPress={onPress}
      style={[
        styles.button,
        variant === 'danger' && styles.buttonDanger,
        variant === 'secondary' && styles.buttonSecondary,
        inactive && { opacity: 0.5 },
      ]}
    >
      {busy ? (
        <ActivityIndicator color="#ffffff" />
      ) : (
        <Text style={variant === 'secondary' ? styles.buttonTextSecondary : styles.buttonText}>{label}</Text>
      )}
    </Pressable>
  );
}
