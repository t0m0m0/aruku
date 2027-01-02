import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StoreApi } from 'zustand/vanilla';

import { PickerMode, TimeValue, kMaxDateOffsetDays } from '@aruku/engine/models/time-value';
import { absoluteMinutes, budgetMinutes } from '@aruku/engine/services/route-plan-builder';

import { calendarPart } from '../../../src/features/picker/calendar-part';
import { TimeField } from '../../../src/features/picker/time-field';
import { stubViewport } from '../../layout/viewport';
import { ja } from '../../../src/i18n/ja';
import type { RouteCore } from '../../../src/state/app-state';
import { createAppStore, type AppStore } from '../../../src/state/store';

const noon = new Date(2026, 8, 11, 12, 0, 0);

let store: StoreApi<AppStore>;

function setup(
  initial: Partial<RouteCore>,
  mode: PickerMode = PickerMode.depart,
  clock: () => Date = () => noon,
) {
  store = createAppStore(initial, clock);
  const label = mode === PickerMode.depart ? ja.homeDepartureLabel : ja.homeArrivalLabel;
  render(<TimeField store={store} mode={mode} label={label} now={clock} />);
  return {
    time: screen.getByLabelText<HTMLInputElement>(ja.timeFieldTime(label)),
    date: screen.getByLabelText<HTMLInputElement>(ja.timeFieldDate(label)),
  };
}

function setupBoth(initial: Partial<RouteCore>, clock: () => Date) {
  store = createAppStore(initial, clock);
  render(
    <>
      <TimeField store={store} mode={PickerMode.depart} label={ja.homeDepartureLabel} now={clock} />
      <TimeField store={store} mode={PickerMode.arrival} label={ja.homeArrivalLabel} now={clock} />
    </>,
  );
  const field = (label: string, kind: '時刻' | '日付') =>
    screen.getByLabelText<HTMLInputElement>(
      kind === '時刻' ? ja.timeFieldTime(label) : ja.timeFieldDate(label),
    );
  return {
    departTime: field(ja.homeDepartureLabel, '時刻'),
    departDate: field(ja.homeDepartureLabel, '日付'),
    arrivalTime: field(ja.homeArrivalLabel, '時刻'),
    arrivalDate: field(ja.homeArrivalLabel, '日付'),
  };
}

const at = (h: number, m: number, dateOffset = 0) => new TimeValue({ h, m, dateOffset });

beforeAll(async () => {
  await calendarPart.load();
});

afterEach(cleanup);

function type(input: HTMLInputElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

describe('時刻の入力', () => {
  it('入れた時刻が状態へ確定する', () => {
    const { time } = setup({ departure: at(13, 0), arrival: at(14, 0) });

    type(time, '13:30');

    expect(store.getState().departure.format()).toBe('13:30');
  });

  it('打ちかけの値は確定しない', () => {
    const { time } = setup({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.change(time, { target: { value: '02:58' } });

    expect(store.getState().departure.format()).toBe('13:00');
    expect(time.value).toBe('02:58');
  });

  it('空のまま離れた欄は元の値へ戻る', () => {
    const { time } = setup({ departure: at(13, 0), arrival: at(14, 0) });

    type(time, '');

    expect(store.getState().departure.format()).toBe('13:00');
    expect(time.value).toBe('13:00');
  });

  it('今日の過ぎた時刻は現在時刻へ寄せ、欄にもそれを出す', () => {
    const { time } = setup({ departure: at(13, 0), arrival: at(14, 0) });

    type(time, '09:00');

    expect(store.getState().departure.format()).toBe('12:00');
    expect(time.value).toBe('12:00');
  });

  it('到着に出発より前を入れると、出発のあとへ寄る', () => {
    const { time } = setup({ departure: at(13, 0), arrival: at(14, 0) }, PickerMode.arrival);

    type(time, '10:00');

    expect(budgetMinutes(store.getState().departure, store.getState().arrival)).toBe(1);
  });
});

describe('↑↓ の刻み', () => {
  it('5分ずつ動かす', () => {
    const { time } = setup({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.keyDown(time, { key: 'ArrowUp' });

    expect(store.getState().departure.format()).toBe('13:05');
  });

  it('日をまたぐ刻みは日付も一緒に動かす', () => {
    const { time, date } = setup({ departure: at(23, 58), arrival: at(23, 59) }, PickerMode.depart);

    fireEvent.keyDown(time, { key: 'ArrowUp' });

    expect(store.getState().departure.format()).toBe('00:03');
    expect(store.getState().departure.dateOffset).toBe(1);
    expect(date.value).toBe('2026-09-12');
  });

  it('選べる範囲の外へは動かさない', () => {
    const { time } = setup(
      { departure: at(0, 2, 0), arrival: at(1, 0, 0) },
      PickerMode.depart,
      () => new Date(2026, 8, 11, 0, 0, 0),
    );

    fireEvent.keyDown(time, { key: 'ArrowDown' });

    expect(store.getState().departure.format()).toBe('00:02');
    expect(store.getState().departure.dateOffset).toBe(0);
  });
});

describe('日付の入力', () => {
  it('選んだ日が今日からの日数へ直る', () => {
    const { date } = setup({ departure: at(13, 0), arrival: at(14, 0) });

    type(date, '2026-09-13');

    expect(store.getState().departure.dateOffset).toBe(2);
    expect(store.getState().departure.format()).toBe('13:00');
  });

  it.each([
    [1, '2026-09-12', '明日'],
    [5, '2026-09-16', '9/16(水)'],
  ])('日付は日付欄だけが示し、別のラベルで重ねない（%i 日後）', (offset, iso, label) => {
    const { date } = setup({ departure: at(13, 0, offset), arrival: at(14, 0, offset) });

    expect(date.value).toBe(iso);
    expect(screen.queryByText(label)).toBeNull();
  });

  it('出発は今日から上限の日まで選べる', () => {
    const { date } = setup({ departure: at(13, 0), arrival: at(14, 0) });

    expect(date.min).toBe('2026-09-11');
    expect(date.max).toBe('2026-12-10');
  });

  it('到着は出発の日より前を出さない', () => {
    const { date } = setup({ departure: at(13, 0, 3), arrival: at(14, 0, 3) }, PickerMode.arrival);

    expect(date.min).toBe('2026-09-14');
  });

  it('押し出された到着は上限の外でもカレンダーに残る', () => {
    const { date } = setup(
      {
        departure: at(23, 0, kMaxDateOffsetDays),
        arrival: at(0, 30, kMaxDateOffsetDays + 1),
      },
      PickerMode.arrival,
    );

    expect(date.value).toBe('2026-12-11');
    expect(date.max).toBe('2026-12-11');
  });
});

describe('開いたまま日を跨いだとき', () => {
  it('確定の前に、出発も到着も新しい今日で数え直す', () => {
    let clock = new Date(2026, 8, 11, 23, 59, 0);
    const { time } = setup(
      { departure: at(23, 59, 0), arrival: at(0, 30, 1) },
      PickerMode.depart,
      () => clock,
    );

    clock = new Date(2026, 8, 12, 0, 1, 0);
    type(time, '00:05');

    expect(store.getState().departure.format()).toBe('00:05');
    expect(store.getState().departure.dateOffset).toBe(0);
    expect(store.getState().arrival.dateOffset).toBe(0);
    expect(
      absoluteMinutes(store.getState().arrival) - absoluteMinutes(store.getState().departure),
    ).toBeGreaterThan(0);
  });
});

describe('開いたまま時間が経ったとき', () => {
  it('同じ日でも「今すぐ」の出発は現在時刻へ追従する', () => {
    let clock = new Date(2026, 8, 11, 9, 0, 0);
    const { time } = setup(
      { departure: new TimeValue({ h: 9, m: 0, isNow: true }), arrival: at(10, 0) },
      PickerMode.arrival,
      () => clock,
    );

    clock = new Date(2026, 8, 11, 12, 0, 0);
    type(time, '13:00');

    expect(store.getState().departure.format()).toBe('12:00');
    expect(store.getState().departure.isNow).toBe(true);
    expect(store.getState().arrival.format()).toBe('13:00');
    expect(budgetMinutes(store.getState().departure, store.getState().arrival)).toBe(60);
  });

  it('値の変わらない blur は「今すぐ」を固定しない', () => {
    const clock = new Date(2026, 8, 11, 9, 0, 0);
    const { time } = setup(
      { departure: new TimeValue({ h: 9, m: 0, isNow: true }), arrival: at(10, 0) },
      PickerMode.depart,
      () => clock,
    );

    fireEvent.blur(time);

    expect(store.getState().departure.isNow).toBe(true);
  });

  it('日を跨いだ詰め直しは、もう片方の欄にも効く', () => {
    let clock = new Date(2026, 8, 11, 23, 59, 0);
    const fields = setupBoth({ departure: at(23, 59, 0), arrival: at(0, 30, 1) }, () => clock);

    clock = new Date(2026, 8, 12, 0, 1, 0);
    type(fields.departTime, '00:05');

    expect(fields.arrivalDate.value).toBe('2026-09-12');

    type(fields.arrivalTime, '01:00');

    expect(store.getState().arrival.dateOffset).toBe(0);
    expect(store.getState().arrival.format()).toBe('01:00');
  });

  it('選び終える前に過ぎてしまった日は、今日へ丸めない', () => {
    let clock = new Date(2026, 8, 11, 23, 55, 0);
    const { date } = setup(
      { departure: at(10, 0, 2), arrival: at(12, 0, 2) },
      PickerMode.arrival,
      () => clock,
    );

    fireEvent.change(date, { target: { value: '2026-09-11' } });
    clock = new Date(2026, 8, 12, 0, 5, 0);
    fireEvent.blur(date);

    expect(store.getState().arrival.format()).toBe('12:00');
    expect(store.getState().arrival.dateOffset).toBe(1);
    expect(date.value).toBe('2026-09-13');
  });
});

describe('時刻を打ってから日付を選ぶ', () => {
  it('打った時刻が、選んだ日付と一緒に確定する', () => {
    const { time, date } = setup({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.change(time, { target: { value: '09:00' } });
    fireEvent.blur(time, { relatedTarget: date });
    fireEvent.change(date, { target: { value: '2026-09-12' } });
    fireEvent.blur(date);

    expect(store.getState().departure.format()).toBe('09:00');
    expect(store.getState().departure.dateOffset).toBe(1);
  });

  it('日付を選んでから時刻を打っても同じ', () => {
    const { time, date } = setup({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.change(date, { target: { value: '2026-09-12' } });
    fireEvent.blur(date, { relatedTarget: time });
    fireEvent.change(time, { target: { value: '09:00' } });
    fireEvent.blur(time);

    expect(store.getState().departure.format()).toBe('09:00');
    expect(store.getState().departure.dateOffset).toBe(1);
  });

  it('日付へ移らずに欄を出たら、今日の過去時刻として切り上げる', () => {
    const { time } = setup({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.change(time, { target: { value: '09:00' } });
    fireEvent.blur(time);

    expect(store.getState().departure.format()).toBe('12:00');
  });
});

describe('デスクトップ幅のステッパー', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('モバイル幅では出さない', () => {
    stubViewport(false);

    setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    expect(screen.queryByRole('button', { name: '出発を5分あとにする' })).toBeNull();
  });

  it('5分あとにする', () => {
    stubViewport(true);
    setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.click(screen.getByRole('button', { name: '出発を5分あとにする' }));

    expect(store.getState().departure.format()).toBe('13:05');
  });

  it('5分まえにする', () => {
    stubViewport(true);
    setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.click(screen.getByRole('button', { name: '出発を5分まえにする' }));

    expect(store.getState().departure.format()).toBe('12:55');
  });

  it('ステッパーを経由して欄の外へ出ても、打った値が確定する', () => {
    stubViewport(true);
    const { time } = setupTime({ departure: at(13, 0), arrival: at(14, 0) });
    const later = screen.getByRole('button', { name: '出発を5分あとにする' });

    fireEvent.change(time, { target: { value: '15:30' } });
    fireEvent.blur(time, { relatedTarget: later });
    expect(store.getState().departure.format()).toBe('13:00');

    fireEvent.blur(later, { relatedTarget: null });

    expect(store.getState().departure.format()).toBe('15:30');
  });

  it('日をまたぐ刻みは日付も一緒に動かす', () => {
    stubViewport(true);
    setupTime({ departure: at(23, 58), arrival: at(23, 59) });

    fireEvent.click(screen.getByRole('button', { name: '出発を5分あとにする' }));

    expect(store.getState().departure.format()).toBe('00:03');
    expect(store.getState().departure.dateOffset).toBe(1);
    expect(dateTrigger('出発').textContent).toBe('明日 · 9月12日 (土)');
  });
});

describe('デスクトップ幅の日送り', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('モバイル幅では出さない', () => {
    stubViewport(false);

    setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    expect(screen.queryByRole('button', { name: '出発を1日あとにする' })).toBeNull();
  });

  it('1日あとにする', () => {
    stubViewport(true);
    setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.click(screen.getByRole('button', { name: '出発を1日あとにする' }));

    expect(store.getState().departure.dateOffset).toBe(1);
    expect(store.getState().departure.format()).toBe('13:00');
    expect(dateTrigger('出発').textContent).toBe('明日 · 9月12日 (土)');
  });

  it('1日まえにする', () => {
    stubViewport(true);
    setupTime({ departure: at(13, 0, 2), arrival: at(14, 0, 2) });

    fireEvent.click(screen.getByRole('button', { name: '出発を1日まえにする' }));

    expect(store.getState().departure.dateOffset).toBe(1);
  });

  it('今日より前へは送れない', () => {
    stubViewport(true);
    setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    const earlier = screen.getByRole<HTMLButtonElement>('button', {
      name: '出発を1日まえにする',
    });

    expect(earlier.disabled).toBe(true);
  });

  it('到着は出発の日より前へ送れない', () => {
    stubViewport(true);
    setupTime({ departure: at(13, 0, 3), arrival: at(14, 0, 3) }, PickerMode.arrival);

    const earlier = screen.getByRole<HTMLButtonElement>('button', {
      name: '到着を1日まえにする',
    });

    expect(earlier.disabled).toBe(true);
  });

  it('選べる最後の日より先へは送れない', () => {
    stubViewport(true);
    setupTime({
      departure: at(13, 0, kMaxDateOffsetDays),
      arrival: at(14, 0, kMaxDateOffsetDays),
    });

    const later = screen.getByRole<HTMLButtonElement>('button', {
      name: '出発を1日あとにする',
    });

    expect(later.disabled).toBe(true);
  });

  it('打ちかけの時刻は、日送りと一緒に確定する', () => {
    stubViewport(true);
    const { time } = setupTime({ departure: at(13, 0), arrival: at(14, 0) });
    const later = screen.getByRole('button', { name: '出発を1日あとにする' });

    fireEvent.change(time, { target: { value: '09:00' } });
    fireEvent.blur(time, { relatedTarget: later });
    fireEvent.click(later);

    expect(store.getState().departure.format()).toBe('09:00');
    expect(store.getState().departure.dateOffset).toBe(1);
  });
});

describe('先頭のアイコン', () => {
  let opened: HTMLInputElement[];

  function stubShowPicker(impl: (input: HTMLInputElement) => void) {
    Object.defineProperty(HTMLInputElement.prototype, 'showPicker', {
      configurable: true,
      value: function (this: HTMLInputElement) {
        impl(this);
      },
    });
  }

  beforeEach(() => {
    opened = [];
    stubShowPicker((input) => opened.push(input));
  });

  afterEach(() => {
    Reflect.deleteProperty(HTMLInputElement.prototype, 'showPicker');
    vi.unstubAllGlobals();
  });

  it.each([true, false])(
    '時計のアイコンで時刻のピッカーを開く（デスクトップ幅: %s）',
    (desktop) => {
      stubViewport(desktop);
      const { time } = setupTime({ departure: at(13, 0), arrival: at(14, 0) });

      fireEvent.click(screen.getByTestId('time-icon'));

      expect(opened).toEqual([time]);
    },
  );

  it('モバイル幅ではカレンダーのアイコンで日付のピッカーを開く', () => {
    stubViewport(false);
    const { date } = setup({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.click(screen.getByTestId('date-icon'));

    expect(opened).toEqual([date]);
  });

  it('デスクトップ幅ではカレンダーのアイコンも日付のボタンの一部', () => {
    stubViewport(true);
    setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    expect(dateTrigger('出発').contains(screen.getByTestId('date-icon'))).toBe(true);
  });

  it('デスクトップ幅ではカレンダーのアイコンでカレンダーを開き、もう一度押すと閉じる', () => {
    stubViewport(true);
    setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.click(screen.getByTestId('date-icon'));
    expect(screen.queryByRole('dialog', { name: '出発の日付' })).not.toBeNull();

    fireEvent.click(screen.getByTestId('date-icon'));
    expect(screen.queryByRole('dialog', { name: '出発の日付' })).toBeNull();
  });

  it('ピッカーを開けないブラウザでも落ちない', () => {
    stubViewport(false);
    stubShowPicker(() => {
      throw new DOMException('not allowed', 'NotAllowedError');
    });
    setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    expect(() => fireEvent.click(screen.getByTestId('time-icon'))).not.toThrow();
  });

  it('showPicker を持たないブラウザでも落ちない', () => {
    stubViewport(false);
    Reflect.deleteProperty(HTMLInputElement.prototype, 'showPicker');
    setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    expect(() => fireEvent.click(screen.getByTestId('time-icon'))).not.toThrow();
  });
});

function dateTrigger(label: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', {
    name: new RegExp(`^${ja.timeFieldDate(label)} `),
  });
}

function dayButton(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name });
}

describe('デスクトップ幅のカレンダー', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('モバイル幅では native の日付欄のまま', () => {
    stubViewport(false);
    const { date } = setup({ departure: at(13, 0), arrival: at(14, 0) });

    expect(date.type).toBe('date');
  });

  it.each([
    [0, '今日 · 9月11日 (金)'],
    [1, '明日 · 9月12日 (土)'],
    [5, '9月16日 (水)'],
  ])('日付は年を落として示し、今日・明日は言葉を添える（%i 日後）', (offset, text) => {
    stubViewport(true);
    setupTime({ departure: at(13, 0, offset), arrival: at(14, 0, offset) });

    expect(dateTrigger('出発').textContent).toBe(text);
    expect(screen.queryByLabelText(ja.timeFieldDate('出発'))).toBeNull();
  });

  it('カレンダーで選んだ日が今日からの日数へ直り、カレンダーが閉じる', () => {
    stubViewport(true);
    const { time } = setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.click(dateTrigger('出発'));
    fireEvent.click(dayButton('9月13日 (日)'));

    expect(store.getState().departure.dateOffset).toBe(2);
    expect(store.getState().departure.format()).toBe('13:00');
    expect(screen.queryByRole('grid')).toBeNull();
    expect(time.value).toBe('13:00');
  });

  it('カレンダーの部品が取れなければ、前後の日へ動かすボタンを案内する（#568）', () => {
    vi.spyOn(calendarPart, 'state').mockReturnValue({ status: 'failed' });
    vi.spyOn(calendarPart, 'load').mockReturnValue(new Promise(() => {}));
    stubViewport(true);
    setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.click(dateTrigger('出発'));
    expect(screen.getByRole('dialog', { name: '出発の日付' }).textContent).toBe(
      ja.calendarUnavailable,
    );

    fireEvent.click(screen.getByRole('button', { name: ja.timeFieldNextDay('出発') }));
    expect(store.getState().departure.dateOffset).toBe(1);
    vi.restoreAllMocks();
  });

  it('カレンダーの部品を待つ間は、読み込み中と伝える（#568）', () => {
    vi.spyOn(calendarPart, 'state').mockReturnValue({ status: 'loading' });
    vi.spyOn(calendarPart, 'load').mockReturnValue(new Promise(() => {}));
    stubViewport(true);
    setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.click(dateTrigger('出発'));

    expect(screen.getByRole('status').textContent).toBe(ja.calendarLoading);
    vi.restoreAllMocks();
  });

  it('選べる範囲の外の日は押せない', () => {
    stubViewport(true);
    setupTime({ departure: at(13, 0, 3), arrival: at(14, 0, 3) }, PickerMode.arrival);

    fireEvent.click(dateTrigger('到着'));

    expect(dayButton('9月13日 (日)').disabled).toBe(true);
    expect(dayButton('9月14日 (月)、選択中').disabled).toBe(false);
  });

  it('打った時刻が、カレンダーで選んだ日と一緒に確定する', () => {
    stubViewport(true);
    const { time } = setupTime({ departure: at(13, 0), arrival: at(14, 0) });
    const trigger = dateTrigger('出発');

    fireEvent.change(time, { target: { value: '09:00' } });
    fireEvent.blur(time, { relatedTarget: trigger });
    fireEvent.click(trigger);
    const day = dayButton('9月12日 (土)');
    fireEvent.blur(trigger, { relatedTarget: day });
    expect(store.getState().departure.format()).toBe('13:00');

    fireEvent.click(day);

    expect(store.getState().departure.format()).toBe('09:00');
    expect(store.getState().departure.dateOffset).toBe(1);
  });

  it('日を選ばずにカレンダーから欄の外へ出たら、打った時刻を確定する', () => {
    stubViewport(true);
    const { time } = setupTime({ departure: at(13, 0), arrival: at(14, 0) });
    const trigger = dateTrigger('出発');

    fireEvent.change(time, { target: { value: '15:30' } });
    fireEvent.blur(time, { relatedTarget: trigger });
    fireEvent.click(trigger);
    const day = dayButton('9月12日 (土)');
    fireEvent.blur(trigger, { relatedTarget: day });
    fireEvent.blur(day, { relatedTarget: null });

    expect(store.getState().departure.format()).toBe('15:30');
    expect(store.getState().departure.dateOffset).toBe(0);
  });
});

describe('デスクトップ幅のカレンダー（PR #425 のレビュー）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('開いたまま日を跨いでから開くと、新しい今日で数え直す', () => {
    stubViewport(true);
    let clock = new Date(2026, 8, 11, 23, 50, 0);
    store = createAppStore({ departure: at(23, 55), arrival: at(23, 59) }, () => clock);
    render(
      <TimeField
        store={store}
        mode={PickerMode.depart}
        label={ja.homeDepartureLabel}
        now={() => clock}
      />,
    );

    clock = new Date(2026, 8, 12, 0, 10, 0);
    fireEvent.click(dateTrigger('出発'));

    expect(dateTrigger('出発').textContent).toBe('今日 · 9月12日 (土)');
    expect(dayButton('9月11日 (金)').disabled).toBe(true);
  });

  it('打ちかけの時刻は、日を跨いでから開いても捨てない', () => {
    stubViewport(true);
    let clock = new Date(2026, 8, 11, 23, 50, 0);
    store = createAppStore({ departure: at(23, 55), arrival: at(23, 59) }, () => clock);
    render(
      <TimeField
        store={store}
        mode={PickerMode.depart}
        label={ja.homeDepartureLabel}
        now={() => clock}
      />,
    );
    const time = screen.getByLabelText<HTMLInputElement>(ja.timeFieldTime('出発'));
    const trigger = dateTrigger('出発');

    fireEvent.change(time, { target: { value: '23:58' } });
    fireEvent.blur(time, { relatedTarget: trigger });
    clock = new Date(2026, 8, 12, 0, 10, 0);
    fireEvent.click(trigger);
    fireEvent.click(dayButton('9月13日 (日)'));

    expect(store.getState().departure.format()).toBe('23:58');
    expect(store.getState().departure.dateOffset).toBe(1);
  });

  it('今日と選んでいる日は、読み上げでも分かる', () => {
    stubViewport(true);
    setupTime({ departure: at(13, 0, 2), arrival: at(14, 0, 2) });

    fireEvent.click(dateTrigger('出発'));

    expect(dayButton('今日、9月11日 (金)')).toBeTruthy();
    expect(dayButton('9月13日 (日)、選択中')).toBeTruthy();
  });

  it('カレンダーを開いたまま幅がモバイルへ変わったら、打った時刻を確定して閉じる', () => {
    const viewport = stubViewport(true);
    const { time } = setupTime({ departure: at(13, 0), arrival: at(14, 0) });
    const trigger = dateTrigger('出発');

    fireEvent.change(time, { target: { value: '15:30' } });
    fireEvent.blur(time, { relatedTarget: trigger });
    fireEvent.click(trigger);
    dayButton('9月12日 (土)').focus();
    viewport.cross(false);

    expect(store.getState().departure.format()).toBe('15:30');

    viewport.cross(true);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('時刻を打っている途中で幅が変わっても、打ちかけを確定しない', () => {
    const viewport = stubViewport(true);
    const { time } = setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    time.focus();
    fireEvent.change(time, { target: { value: '' } });
    viewport.cross(false);

    expect(time.value).toBe('');
    expect(store.getState().departure.format()).toBe('13:00');
  });

  it('カレンダーはどの欄の日付かを名乗る', () => {
    stubViewport(true);
    setupTime({ departure: at(13, 0), arrival: at(14, 0) }, PickerMode.arrival);

    fireEvent.click(dateTrigger('到着'));

    expect(screen.getByRole('dialog', { name: '到着の日付' })).toBeTruthy();
  });

  it('曜日の見出しに英語の読み上げ名を残さない', () => {
    stubViewport(true);
    setupTime({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.click(dateTrigger('出発'));
    const labels = Array.from(screen.getByRole('grid').querySelectorAll('th[scope="col"]'), (th) =>
      th.getAttribute('aria-label'),
    );

    expect(labels).toEqual(['日曜日', '月曜日', '火曜日', '水曜日', '木曜日', '金曜日', '土曜日']);
  });

  it('日付を入れかけたまま幅がデスクトップへ変わっても、入れた日を確定する', () => {
    const viewport = stubViewport(false);
    const { date } = setup({ departure: at(13, 0), arrival: at(14, 0) });

    fireEvent.change(date, { target: { value: '2026-09-13' } });
    viewport.cross(true);

    expect(store.getState().departure.dateOffset).toBe(2);
    expect(dateTrigger('出発').textContent).toBe('9月13日 (日)');
  });
});

function setupTime(initial: Partial<RouteCore>, mode: PickerMode = PickerMode.depart) {
  store = createAppStore(initial, () => noon);
  const label = mode === PickerMode.depart ? ja.homeDepartureLabel : ja.homeArrivalLabel;
  render(<TimeField store={store} mode={mode} label={label} now={() => noon} />);
  return { time: screen.getByLabelText<HTMLInputElement>(ja.timeFieldTime(label)) };
}
