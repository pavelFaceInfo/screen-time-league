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

  test('fmtMinutes', () {
    expect(fmtMinutes(47), '47m');
    expect(fmtMinutes(323.4), '5h 23m');
    expect(fmtMinutes(65), '1h 05m');
  });
}
