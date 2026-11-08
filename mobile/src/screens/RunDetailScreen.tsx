import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, Text, TextInput, View } from 'react-native';

import { ApiError, type Approval } from '../api/client';
import { confirmPresence } from '../approve/presence';
import { useSession } from '../session/SessionContext';
import { Button } from '../ui/Button';
import { styles } from '../ui/styles';
import { formatTime, tierLabel } from './format';

// Back to the list. A run opened from a notification may have no screen behind it.
function leave() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export default function RunDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { client, handleError } = useSession();
  const [run, setRun] = useState<Approval | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    if (!client || !id) return;
    try {
      setRun(await client.approval(id));
    } catch (e) {
      setMessage(await handleError(e));
    }
  }, [client, id, handleError]);

  useEffect(() => {
    load();
  }, [load]);

  // When the run changed under us, show the new content so the human reviews it again.
  async function fail(e: unknown) {
    setMessage(await handleError(e));
    if (e instanceof ApiError && e.kind === 'changed') await load();
  }

  async function onApprove() {
    if (!client || !run) return;
    setBusy('approve');
    setMessage(null);
    try {
      let challenge: string | undefined;
      if (run.step_up_required) {
        // 1. Ask for a single-use challenge bound to the actions shown on screen.
        //    The server refuses (412) if they already changed.
        ({ challenge } = await client.requestChallenge(run.run_id, run.actions_hash));
        // 2. Check the phone's owner is present. Local only; the server checks the challenge.
        const presence = await confirmPresence(`Approve ${run.actions.length} change(s) by ${run.agent}`);
        if (!presence.ok) {
          setMessage(presence.reason);
          return;
        }
      }
      // 3. Approve. The server applies only if the actions still match the hash.
      await client.approve(run.run_id, run.actions_hash, challenge);
      leave();
    } catch (e) {
      await fail(e);
    } finally {
      setBusy(null);
    }
  }

  async function onReject() {
    if (!client || !run) return;
    if (!reason.trim()) {
      setMessage('Say why you are rejecting it. The reason goes in the audit log.');
      return;
    }
    setBusy('reject');
    setMessage(null);
    try {
      await client.reject(run.run_id, reason.trim());
      leave();
    } catch (e) {
      await fail(e);
    } finally {
      setBusy(null);
    }
  }

  if (!run) {
    return (
      <View style={[styles.screen, styles.content]}>
        {message ? <Text style={styles.error}>{message}</Text> : <ActivityIndicator />}
      </View>
    );
  }

  const waiting = run.status === 'awaiting_approval';
  const issues = Object.entries(run.evidence.issues_read);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.title}>{run.agent}</Text>
      <Text style={styles.muted}>
        {tierLabel(run.tier)} · owner {run.owner ?? 'unknown'} · staged {formatTime(run.staged_at)}
      </Text>
      {run.answer ? <Text style={styles.text}>{run.answer}</Text> : null}

      <Text style={styles.heading}>What will change</Text>
      {run.actions.map((a, i) => (
        <View key={a.id} style={styles.card}>
          <Text style={styles.text}>
            {i + 1}. {a.summary}
          </Text>
          <Text style={styles.muted}>
            {a.tool} · {a.status}
          </Text>
        </View>
      ))}

      <Text style={styles.heading}>Evidence the guards checked</Text>
      <View style={styles.card}>
        {run.evidence.reads.map((r, i) => (
          <Text key={`${r.tool}-${i}`} style={styles.text}>
            Read {r.tool} ({r.items ?? 0} item(s))
          </Text>
        ))}
        {issues.map(([issue, status]) => (
          <Text key={issue} style={styles.muted}>
            {issue}: {status}
          </Text>
        ))}
        {run.evidence.reads.length === 0 ? <Text style={styles.muted}>The agent read nothing.</Text> : null}
        {run.evidence.guard_rejections.map((p, i) => (
          <Text key={`g-${i}`} style={styles.error}>
            Earlier draft refused: {p}
          </Text>
        ))}
      </View>

      {message ? <Text style={styles.error}>{message}</Text> : null}

      {waiting ? (
        <View style={{ gap: 8 }}>
          <Button
            label={run.step_up_required ? 'Approve (confirm with biometrics)' : 'Approve'}
            onPress={onApprove}
            busy={busy === 'approve'}
            disabled={busy !== null}
          />
          {rejecting ? (
            <>
              <TextInput
                style={styles.input}
                value={reason}
                onChangeText={setReason}
                placeholder="Why are you rejecting this?"
                accessibilityLabel="Reject reason"
              />
              <Button
                label="Confirm reject"
                variant="danger"
                onPress={onReject}
                busy={busy === 'reject'}
                disabled={busy !== null}
              />
            </>
          ) : (
            <Button label="Reject" variant="secondary" onPress={() => setRejecting(true)} disabled={busy !== null} />
          )}
        </View>
      ) : (
        <Text style={styles.muted}>This run is {run.status}. Nothing to decide.</Text>
      )}
    </ScrollView>
  );
}
