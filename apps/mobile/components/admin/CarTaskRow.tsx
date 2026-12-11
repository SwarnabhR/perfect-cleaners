import { memo } from 'react';
import { View } from 'react-native';
import { Actions, Btn, CallBtn, Card, Meta, Mono, Row, Title } from './kit';
import { useThemeColors } from '../../theme';
import { formatClock } from '../../lib/sessions';
import type { AdminTask } from '../../lib/adminCars';

interface Props {
  task: AdminTask;
  /** Future-day rows are read-only: the server refuses actions before the day is due. */
  actionable: boolean;
  busy: boolean;
  disabled: boolean;
  showPlace?: boolean;
  onDone: (t: AdminTask) => void;
  onUnavailable: (t: AdminTask, unavailable: boolean) => void;
}

function CarTaskRow({ task: t, actionable, busy, disabled, showPlace, onDone, onUnavailable }: Props) {
  const c = useThemeColors();
  const car = t.car;
  const stateColor = t.state === 'done' ? c.success : t.state === 'in_progress' ? c.warning : t.state === 'unavailable' ? c.fg4 : c.fg3;
  const stateLabel = t.state === 'done' ? 'DONE' : t.state === 'in_progress' ? 'IN PROGRESS' : t.state === 'unavailable' ? 'NOT AVAILABLE' : 'PENDING';

  return (
    <Card style={{ opacity: t.state === 'unavailable' ? 0.65 : 1 }}>
      <Row>
        <Title>{car.carPlate || '—'}</Title>
        <Mono color={stateColor}>{t.service === 'deep-clean' ? 'DEEP CLEAN · ' : ''}{stateLabel}</Mono>
      </Row>
      {showPlace ? <Mono>{t.societyName.toUpperCase()} · {t.tower.toUpperCase()}</Mono> : null}
      <Meta>
        {[car.carMake, car.carModel].filter(Boolean).join(' ')}
        {car.vehicleCategory === 'two-wheeler' ? ' · 2W' : ''}
      </Meta>
      <Meta>
        {[car.unitNumber && `Flat ${car.unitNumber}`, car.parkingLevel, car.parkingNumber].filter(Boolean).join(' · ')}
        {typeof car.preferredTime === 'number' ? `  ·  ${formatClock(car.preferredTime)}` : ''}
      </Meta>
      <Row>
        <Meta color={c.fg}>{car.customerName ?? ''}</Meta>
        <CallBtn phone={car.customerPhone} name={car.customerName} />
      </Row>
      {actionable && t.state !== 'done' ? (
        <View>
          <Actions>
            {t.state === 'unavailable' ? (
              <Btn variant="ghost" label="Car is here" onPress={() => onUnavailable(t, false)} disabled={disabled} busy={busy} />
            ) : (
              <>
                {!t.anyTaskDone ? <Btn variant="ghost" label="Not available" onPress={() => onUnavailable(t, true)} disabled={disabled} /> : null}
                <Btn label="Mark clean" onPress={() => onDone(t)} disabled={disabled} busy={busy} flex={1.4} />
              </>
            )}
          </Actions>
        </View>
      ) : null}
    </Card>
  );
}

export default memo(CarTaskRow);
