import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, TextInput } from 'react-native';

import { userMessage } from '../api/client';
import { useSession } from '../session/SessionContext';
import { validateBaseUrl } from '../session/storage';
import { Button } from '../ui/Button';
import { styles } from '../ui/styles';

export default function SignInScreen() {
  const { signIn } = useSession();
  const [baseUrl, setBaseUrl] = useState('');
  const [operator, setOperator] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit() {
    const urlProblem = validateBaseUrl(baseUrl, __DEV__);
    if (urlProblem) return setError(urlProblem);
    if (!operator.trim() || !apiKey) return setError('Enter your operator email and key.');
    setBusy(true);
    setError(null);
    try {
      // On success the session changes and the router shows the approvals list.
      await signIn({ baseUrl: baseUrl.trim(), operator: operator.trim(), apiKey });
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Connect to governed-agents</Text>
        <Text style={styles.muted}>
          The key is stored in the phone's secure keychain. It is sent only to the URL below.
        </Text>
        <Text style={styles.heading}>API URL</Text>
        <TextInput
          style={styles.input}
          value={baseUrl}
          onChangeText={setBaseUrl}
          placeholder="https://agents.example.com"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
        />
        <Text style={styles.heading}>Operator email</Text>
        <TextInput
          style={styles.input}
          value={operator}
          onChangeText={setOperator}
          placeholder="you@example.com"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
        />
        <Text style={styles.heading}>Operator key</Text>
        <TextInput
          style={styles.input}
          value={apiKey}
          onChangeText={setApiKey}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
        />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Button label="Sign in" onPress={onSubmit} busy={busy} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
