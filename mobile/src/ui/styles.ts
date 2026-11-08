import { StyleSheet } from 'react-native';

export const colors = {
  text: '#1a1a1a',
  muted: '#666666',
  border: '#dddddd',
  background: '#ffffff',
  card: '#f6f6f6',
  primary: '#1f5fbf',
  danger: '#b3261e',
  warning: '#8a5a00',
};

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: 16, gap: 12 },
  title: { fontSize: 20, fontWeight: '600', color: colors.text },
  heading: { fontSize: 16, fontWeight: '600', color: colors.text, marginTop: 8 },
  text: { fontSize: 15, color: colors.text },
  muted: { fontSize: 13, color: colors.muted },
  error: { fontSize: 14, color: colors.danger },
  card: { backgroundColor: colors.card, borderRadius: 8, padding: 12, gap: 4 },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    padding: 10,
    fontSize: 15,
    color: colors.text,
  },
  button: { borderRadius: 8, padding: 14, alignItems: 'center', backgroundColor: colors.primary },
  buttonDanger: { backgroundColor: colors.danger },
  buttonSecondary: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  buttonText: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
  buttonTextSecondary: { color: colors.text, fontSize: 16, fontWeight: '600' },
  badge: { alignSelf: 'flex-start', borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 },
});
