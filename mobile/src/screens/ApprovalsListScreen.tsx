import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { FlatList, Pressable, RefreshControl, Text, View } from 'react-native';

import type { Approval } from '../api/client';
import { useSession } from '../session/SessionContext';
import { Button } from '../ui/Button';
import { colors, styles } from '../ui/styles';
import { formatTime, tierLabel } from './format';

export default function ApprovalsListScreen() {
  const { client, handleError, signOut, config } = useSession();
  const [items, setItems] = useState<Approval[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!client) return;
    setRefreshing(true);
    try {
      setItems(await client.pendingApprovals());
      setError(null);
    } catch (e) {
      setError(await handleError(e));
    } finally {
      setRefreshing(false);
    }
  }, [client, handleError]);

  // Reload whenever the list comes back into view, e.g. after approving a run.
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.content}
      data={items}
      keyExtractor={(item) => item.run_id}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} />}
      ListHeaderComponent={
        <View style={{ gap: 4 }}>
          <Text style={styles.muted}>Signed in as {config?.operator}</Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>
      }
      ListEmptyComponent={
        refreshing ? undefined : <Text style={styles.muted}>Nothing is waiting for approval. Pull to refresh.</Text>
      }
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push({ pathname: '/approvals/[id]', params: { id: item.run_id } })}
          style={styles.card}
        >
          <Text style={styles.heading}>{item.agent}</Text>
          <Text style={[styles.muted, item.tier === 'writes' && { color: colors.warning }]}>
            {tierLabel(item.tier)} · {item.actions.length} staged · {formatTime(item.staged_at)}
          </Text>
          {item.actions.slice(0, 2).map((a) => (
            <Text key={a.id} style={styles.text} numberOfLines={1}>
              {a.summary}
            </Text>
          ))}
        </Pressable>
      )}
      ListFooterComponent={<Button label="Sign out" variant="secondary" onPress={signOut} />}
    />
  );
}
