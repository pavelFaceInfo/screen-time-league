/// Pure ranking logic (no Flutter), unit-tested in test/ranking_test.dart.
library;

class Entry {
  final DateTime date; // local date, time 00:00
  final String player;
  final int minutes;
  final String source;
  final String device;
  Entry(this.date, this.player, this.minutes, this.source, this.device);

  factory Entry.fromJson(Map<String, dynamic> j) => Entry(
        parseDay(j['date'] as String),
        (j['player'] as String).trim(),
        (j['minutes'] as num).round(),
        (j['source'] ?? '') as String,
        (j['device'] ?? '') as String,
      );
}

DateTime parseDay(String s) {
  final p = s.split('-').map(int.parse).toList();
  return DateTime(p[0], p[1], p[2]);
}

DateTime dayOnly(DateTime d) => DateTime(d.year, d.month, d.day);

/// Inclusive range of days.
class DayRange {
  final DateTime start, end;
  DayRange(DateTime s, DateTime e)
      : start = dayOnly(s),
        end = dayOnly(e);
  bool contains(DateTime d) => !d.isBefore(start) && !d.isAfter(end);
  int get lengthDays => DateTime.utc(end.year, end.month, end.day)
          .difference(DateTime.utc(start.year, start.month, start.day))
          .inDays +
      1;
}

enum Preset { yesterday, last7, last30, thisMonth, lastMonth, allTime, custom }

const presetLabels = {
  Preset.yesterday: 'Yesterday',
  Preset.last7: 'Last 7 days',
  Preset.last30: 'Last 30 days',
  Preset.thisMonth: 'This month',
  Preset.lastMonth: 'Last month',
  Preset.allTime: 'All time',
  Preset.custom: 'Custom…',
};

/// Ranges end yesterday unless [includeToday]: today is still being counted and would drag averages down.
DayRange presetRange(Preset p, DateTime now, {bool includeToday = false, DateTime? earliest}) {
  final today = dayOnly(now);
  final last = includeToday ? today : today.subtract(const Duration(days: 1));
  switch (p) {
    case Preset.yesterday:
      final y = today.subtract(const Duration(days: 1));
      return DayRange(y, y);
    case Preset.last7:
      return DayRange(last.subtract(const Duration(days: 6)), last);
    case Preset.last30:
      return DayRange(last.subtract(const Duration(days: 29)), last);
    case Preset.thisMonth:
      final first = DateTime(today.year, today.month, 1);
      // On the 1st, "this month so far" without today is empty: fall back to today.
      return DayRange(first, last.isBefore(first) ? today : last);
    case Preset.lastMonth:
      return DayRange(DateTime(today.year, today.month - 1, 1), DateTime(today.year, today.month, 0));
    case Preset.allTime:
    case Preset.custom:
      return DayRange(earliest ?? last, last);
  }
}

class PlayerStats {
  final String player;
  final Map<DateTime, int> perDay; // summed across devices
  final Set<String> sources;
  PlayerStats(this.player, this.perDay, this.sources);

  int get daysLogged => perDay.length;
  int get totalMinutes => perDay.values.fold(0, (a, b) => a + b);
  double get averageMinutes => daysLogged == 0 ? 0 : totalMinutes / daysLogged;
  int get bestDay => perDay.values.reduce((a, b) => a < b ? a : b);
  int get worstDay => perDay.values.reduce((a, b) => a > b ? a : b);
}

/// Groups by player (case/whitespace-insensitive), sums devices per day, averages over days that have data.
/// Sorted by average, lowest first when [lowestWins]. Players with no data in range are left out.
List<PlayerStats> rank(Iterable<Entry> entries, DayRange range, {bool lowestWins = true}) {
  final byKey = <String, Map<DateTime, int>>{};
  final names = <String, String>{};
  final sources = <String, Set<String>>{};
  for (final e in entries) {
    if (!range.contains(e.date) || e.player.trim().isEmpty) continue;
    final key = e.player.trim().toLowerCase().replaceAll(RegExp(r'\s+'), ' ');
    names.putIfAbsent(key, () => e.player.trim());
    final days = byKey.putIfAbsent(key, () => {});
    days[e.date] = (days[e.date] ?? 0) + e.minutes;
    sources.putIfAbsent(key, () => {}).add(e.source);
  }
  final list = [
    for (final k in byKey.keys) PlayerStats(names[k]!, byKey[k]!, sources[k]!),
  ];
  list.sort((a, b) {
    final c = a.averageMinutes.compareTo(b.averageMinutes);
    if (c != 0) return lowestWins ? c : -c;
    return b.daysLogged.compareTo(a.daysLogged);
  });
  return list;
}

String fmtMinutes(num m) {
  final r = m.round();
  return r >= 60 ? '${r ~/ 60}h ${(r % 60).toString().padLeft(2, '0')}m' : '${r}m';
}
