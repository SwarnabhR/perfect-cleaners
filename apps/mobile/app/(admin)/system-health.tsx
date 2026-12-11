import { useEffect, useState } from 'react';
import { ScrollView } from 'react-native';
import firestore from '@react-native-firebase/firestore';
import AdminScreen from '../../components/AdminScreen';
import { Card, KV, Meta, Mono, Row, Title, listStyle } from '../../components/admin/kit';
import { useThemeColors } from '../../theme';
import {
  CRON_TASKS, CRON_TASK_MAX_AGE_MINUTES, cronHealthState, formatCronInterval, type CronHealthState,
} from '../../lib/cron-tasks';

type Stamp = { toDate?: () => Date } | null | undefined;
interface Health { lastRunStatus?: string; lastRunDetail?: string; lastSuccessAt?: Stamp; lastRunAt?: Stamp }

const when = (v: Stamp) => (v?.toDate
  ? v.toDate().toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  : 'Never');

export default function SystemHealthScreen() {
  const c = useThemeColors();
  const [health, setHealth] = useState<Record<string, Health>>({});
  const [error, setError] = useState('');

  useEffect(() => firestore().collection('cronHealth').onSnapshot(
    snap => { setHealth(Object.fromEntries(snap.docs.map(d => [d.id, d.data() as Health]))); setError(''); },
    err => setError(err.message),
  ), []);

  // Four states, four different fixes — see lib/cron-tasks.
  const ui: Record<CronHealthState, { label: string; color: string; fix?: string }> = {
    healthy: { label: 'HEALTHY', color: c.success },
    failed:  { label: 'LAST RUN FAILED', color: c.danger, fix: 'The job ran but the endpoint errored. Check the detail below.' },
    stale:   { label: 'STALE', color: c.warning, fix: 'It used to succeed but has stopped being called. Check the job is enabled on cron-jobs.org.' },
    never:   { label: 'NEVER RUN', color: c.warning, fix: 'No run recorded. Check the job is registered on cron-jobs.org.' },
  };

  return (
    <AdminScreen back eyebrow="[OPERATIONS]" title="System health">
      <ScrollView contentContainerStyle={listStyle}>
        <Meta>Last reported result for each required automated task.</Meta>
        {error ? <Meta color={c.danger}>{error}</Meta> : null}
        {CRON_TASKS.map(task => {
          const h = health[task];
          const state = cronHealthState(task, h);
          const u = ui[state];
          return (
            <Card key={task} accent={u.color}>
              <Row>
                <Title>{task.replace(/-/g, ' ')}</Title>
                <Mono color={u.color}>{u.label}</Mono>
              </Row>
              <KV label="Last success" value={when(h?.lastSuccessAt)} />
              <KV label="Last run" value={when(h?.lastRunAt)} />
              <KV label="Expected every" value={formatCronInterval(CRON_TASK_MAX_AGE_MINUTES[task])} />
              {u.fix ? <Meta color={c.fg}>{u.fix}</Meta> : null}
              {state !== 'healthy' && h?.lastRunDetail ? <Meta>{h.lastRunDetail}</Meta> : null}
            </Card>
          );
        })}
      </ScrollView>
    </AdminScreen>
  );
}
