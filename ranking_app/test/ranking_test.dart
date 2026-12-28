import 'package:flutter_test/flutter_test.dart';
import 'package:screentime_league/ranking.dart';

Entry e(String d, String p, int m, [String device = 'a', String source = 'android']) =>
    Entry(parseDay(d), p, m, source, device);

void main() {
  final now = DateTime(2026, 12, 14, 15, 30);

  test('presets end yesterday by default', () {
    final r = presetRange(Preset.last7, now);
    expect(r.start, DateTime(2026, 12, 7));
    expect(r.end, DateTime(2026, 12, 13));
    expect(r.lengthDays, 7);
    expect(presetRange(Preset.last7, now, includeToday: true).end, DateTime(2026, 12, 14));
    expect(presetRange(Preset.yesterday, now).lengthDays, 1);
    expect(presetRange(Preset.lastMonth, now).start, DateTime(2026, 11, 1));
    expect(presetRange(Preset.lastMonth, now).end, DateTime(2026, 11, 30));
    expect(presetRange(Preset.lastMonth, DateTime(2027, 1, 5)).start, DateTime(2026, 12, 1));
    expect(presetRange(Preset.thisMonth, now).start, DateTime(2026, 12, 1));
    expect(presetRange(Preset.thisMonth, DateTime(2026, 12, 1, 9)).end, DateTime(2026, 12, 1));
    expect(presetRange(Preset.allTime, now, earliest: DateTime(2026, 10, 3)).lengthDays, 72);
  });

  // Only bites when the tests run in a zone with DST, e.g. TZ=Europe/Bucharest.
  test('presets are right the day after the clocks go forward', () {
    final monday = DateTime(2027, 3, 29, 10); // EU clocks changed on Sunday 28 March
    expect(presetRange(Preset.yesterday, monday).start, DateTime(2027, 3, 28));
    expect(presetRange(Preset.last7, monday).start, DateTime(2027, 3, 22));
    expect(presetRange(Preset.last7, monday).end, DateTime(2027, 3, 28));
    expect(presetRange(Preset.last30, monday).start, DateTime(2027, 2, 27));
    expect(presetRange(Preset.last7, monday, includeToday: true).start, DateTime(2027, 3, 23));
  });

  test('range length is DST-proof', () {
    expect(DayRange(DateTime(2026, 3, 1), DateTime(2026, 3, 31)).lengthDays, 31);
    expect(DayRange(DateTime(2026, 10, 1), DateTime(2026, 10, 31)).lengthDays, 31);
  });

  test('rank: averages over logged days, sums devices, merges name spellings', () {
    final rows = [
      e('2026-12-12', 'Ana', 100),
      e('2026-12-13', 'Ana', 200),
      e('2026-12-13', 'ana ', 50, 'tablet'), // same person, second device
      e('2026-12-13', 'Bo', 120, 'ios', 'ios-form'),
      e('2026-12-01', 'Bo', 10), // outside range
      e('2026-12-14', 'Bo', 1), // today, excluded
    ];
    final r = rank(rows, presetRange(Preset.last7, now));
    expect(r.map((p) => p.player), ['Bo', 'Ana']);
    expect(r[0].averageMinutes, 120);
    expect(r[1].averageMinutes, 175); // (100 + 250) / 2
    expect(r[1].perDay[DateTime(2026, 12, 13)], 250);
    expect(r[1].daysLogged, 2);
    expect(r[0].sources, {'ios-form'});

    final desc = rank(rows, presetRange(Preset.last7, now), lowestWins: false);
    expect(desc.first.player, 'Ana');
  });

  test('ties broken by more logged days', () {
    final r = rank([e('2026-12-12', 'A', 60), e('2026-12-12', 'B', 60), e('2026-12-13', 'B', 60)],
        presetRange(Preset.last7, now));
    expect(r.first.player, 'B');
  });

  test('compareRange: the days right before the selected range', () {
    final last7 = presetRange(Preset.last7, now); // 7–13 Dec
    final week = compareRange(CompareTo.previousWeek, last7);
    expect([week.start, week.end], [DateTime(2026, 11, 30), DateTime(2026, 12, 6)]);

    final last30 = presetRange(Preset.last30, now);
    expect(compareRange(CompareTo.previousWeek, last30).lengthDays, 7);
    final period = compareRange(CompareTo.previousPeriod, last30);
    expect(period.lengthDays, 30);
    expect(period.end, DateTime(2026, 11, 13));

    final custom = DayRange(DateTime(2026, 10, 1), DateTime(2026, 10, 5));
    expect(compareRange(CompareTo.custom, last7, custom: custom), same(custom));
    expect(compareRange(CompareTo.custom, last7).start, week.start);
  });

  test('percentChange', () {
    PlayerStats s(int m) => PlayerStats('A', {DateTime(2026, 12, 1): m}, {});
    expect(percentChange(s(90), s(120)), closeTo(-25, 1e-9));
    expect(percentChange(s(150), s(120)), closeTo(25, 1e-9));
    expect(percentChange(s(90), null), isNull);
    expect(percentChange(s(90), s(0)), isNull);
  });

  test('sortByChange: most improved first, no baseline last', () {
    PlayerStats s(String p, int m) => PlayerStats(p, {DateTime(2026, 12, 1): m}, {});
    final now = [s('New', 10), s('Worse', 60), s('Better', 300)];
    final before = {'worse': s('Worse', 50), 'better': s('Better', 400)};
    expect(sortByChange(now, before).map((p) => p.player), ['Better', 'Worse', 'New']);
    expect(sortByChange(now, before, lowestWins: false).map((p) => p.player), ['Worse', 'Better', 'New']);
    expect(sortByChange(now, {}).map((p) => p.player), ['New', 'Worse', 'Better']);
  });

  test('fmtMinutes', () {
    expect(fmtMinutes(47), '47m');
    expect(fmtMinutes(323.4), '5h 23m');
    expect(fmtMinutes(65), '1h 05m');
  });
}
