import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

import 'ranking.dart';

/// Baked in at build time:  --dart-define=ENDPOINT=https://script.google.com/macros/s/…/exec --dart-define=TOKEN=…
const kDefaultEndpoint = String.fromEnvironment('ENDPOINT');
const kDefaultToken = String.fromEnvironment('TOKEN');

void main() => runApp(const LeagueApp());

class LeagueApp extends StatelessWidget {
  const LeagueApp({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Clasament Screen Time',
        theme: ThemeData(colorSchemeSeed: Colors.teal, useMaterial3: true),
        darkTheme: ThemeData(colorSchemeSeed: Colors.teal, brightness: Brightness.dark, useMaterial3: true),
        home: const LeaguePage(),
      );
}

class LeaguePage extends StatefulWidget {
  const LeaguePage({super.key});
  @override
  State<LeaguePage> createState() => _LeaguePageState();
}

class _LeaguePageState extends State<LeaguePage> {
  String endpoint = kDefaultEndpoint, token = kDefaultToken;
  List<Entry> entries = [];
  bool loading = true;
  String? error;
  DateTime? fetchedAt;

  Preset preset = Preset.last7;
  DayRange? customRange;
  bool includeToday = false;
  bool lowestWins = true;
  bool compare = true;
  bool byChange = false; // order by % change instead of average; only while comparing
  CompareTo compareTo = CompareTo.previousWeek;
  DayRange? customCompare;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final prefs = await SharedPreferences.getInstance();
    endpoint = prefs.getString('endpoint') ?? kDefaultEndpoint;
    token = prefs.getString('token') ?? kDefaultToken;
    lowestWins = prefs.getBool('lowestWins') ?? true;
    compare = prefs.getBool('compare') ?? true;
    byChange = prefs.getBool('byChange') ?? false;
    compareTo = CompareTo.values.asNameMap()[prefs.getString('compareTo')] ?? CompareTo.previousWeek;
    if (endpoint.isEmpty) {
      setState(() => loading = false);
      if (mounted) _settings();
      return;
    }
    await _fetch();
  }

  Future<void> _fetch() async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final uri = Uri.parse(endpoint).replace(queryParameters: {'action': 'data', 'token': token});
      final res = await http.get(uri).timeout(const Duration(seconds: 40));
      if (res.statusCode != 200) throw 'HTTP ${res.statusCode}';
      final body = jsonDecode(res.body) as Map<String, dynamic>;
      if (body['ok'] != true) throw body['error'] ?? 'Server error';
      final rows = (body['rows'] as List).cast<Map<String, dynamic>>().map(Entry.fromJson).toList();
      setState(() {
        entries = rows;
        fetchedAt = DateTime.now();
      });
    } catch (e) {
      setState(() => error = e is FormatException ? 'Unexpected reply — is the web app deployed for "Anyone"?' : '$e');
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  DayRange get range {
    final earliest = entries.isEmpty ? null : entries.map((e) => e.date).reduce((a, b) => a.isBefore(b) ? a : b);
    if (preset == Preset.custom && customRange != null) return customRange!;
    return presetRange(preset, DateTime.now(), includeToday: includeToday, earliest: earliest);
  }

  Future<void> _pickCustom() async {
    final now = DateTime.now();
    final picked = await showDateRangePicker(
      context: context,
      firstDate: DateTime(now.year - 3),
      lastDate: dayOnly(now),
      initialDateRange: DateTimeRange(start: range.start, end: range.end),
    );
    if (picked != null) {
      setState(() {
        preset = Preset.custom;
        customRange = DayRange(picked.start, picked.end);
      });
    }
  }

  Future<void> _setCompare(bool on) async {
    setState(() => compare = on);
    (await SharedPreferences.getInstance()).setBool('compare', on);
  }

  Future<void> _setByChange(bool on) async {
    setState(() => byChange = on);
    (await SharedPreferences.getInstance()).setBool('byChange', on);
  }

  Future<void> _setCompareTo(CompareTo c) async {
    if (c == CompareTo.custom) {
      final now = DateTime.now();
      final current = compareRange(compareTo, range, custom: customCompare);
      final first = DateTime(now.year - 3);
      final picked = await showDateRangePicker(
        context: context,
        helpText: 'Compare with',
        firstDate: current.start.isBefore(first) ? current.start : first,
        lastDate: dayOnly(now),
        initialDateRange: DateTimeRange(start: current.start, end: current.end),
      );
      if (picked == null || !mounted) return;
      // Fixed dates go stale, so a custom baseline lasts only until the app is closed.
      setState(() {
        compareTo = c;
        customCompare = DayRange(picked.start, picked.end);
      });
      return;
    }
    setState(() => compareTo = c);
    (await SharedPreferences.getInstance()).setString('compareTo', c.name);
  }

  Future<void> _settings() async {
    final ep = TextEditingController(text: endpoint);
    final tk = TextEditingController(text: token);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Data source'),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          TextField(controller: ep, decoration: const InputDecoration(labelText: 'Web app URL (…/exec)')),
          TextField(controller: tk, decoration: const InputDecoration(labelText: 'Token')),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Save')),
        ],
      ),
    );
    if (ok != true) return;
    final prefs = await SharedPreferences.getInstance();
    endpoint = ep.text.trim();
    token = tk.text.trim();
    await prefs.setString('endpoint', endpoint);
    await prefs.setString('token', token);
    await _fetch();
  }

  @override
  Widget build(BuildContext context) {
    final r = range;
    final byAverage = rank(entries, r, lowestWins: lowestWins);
    final baseRange = compareRange(compareTo, r, custom: customCompare);
    final baseline = {
      if (compare)
        for (final p in rank(entries, baseRange)) playerKey(p.player): p,
    };
    final sortedByChange = compare && byChange;
    final ranked = sortedByChange ? sortByChange(byAverage, baseline, lowestWins: lowestWins) : byAverage;
    final maxAverage = ranked.fold(0.0, (m, p) => p.averageMinutes > m ? p.averageMinutes : m);
    final theme = Theme.of(context);

    return Scaffold(
      appBar: AppBar(
        title: const Text('Clasament Screen Time'),
        actions: [
          IconButton(
            tooltip: sortedByChange
                ? (lowestWins ? 'Most improved ranks first' : 'Least improved ranks first')
                : (lowestWins ? 'Least screen time ranks first' : 'Most screen time ranks first'),
            icon: Icon(lowestWins ? Icons.arrow_upward : Icons.arrow_downward),
            onPressed: () async {
              setState(() => lowestWins = !lowestWins);
              (await SharedPreferences.getInstance()).setBool('lowestWins', lowestWins);
            },
          ),
          IconButton(icon: const Icon(Icons.refresh), onPressed: loading ? null : _fetch),
          IconButton(icon: const Icon(Icons.settings), onPressed: _settings),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _fetch,
        child: ListView(padding: const EdgeInsets.fromLTRB(12, 8, 12, 24), children: [
          Wrap(spacing: 6, runSpacing: 6, children: [
            for (final p in Preset.values)
              ChoiceChip(
                label: Text(p == Preset.custom && customRange != null && preset == Preset.custom
                    ? 'Custom' : presetLabels[p]!),
                selected: preset == p,
                onSelected: (_) => p == Preset.custom ? _pickCustom() : setState(() => preset = p),
              ),
          ]),
          const SizedBox(height: 4),
          Row(children: [
            Expanded(child: Text(_range(r), style: theme.textTheme.bodyMedium)),
            if (preset != Preset.custom && preset != Preset.yesterday && preset != Preset.lastMonth)
              FilterChip(
                label: const Text('incl. today'),
                selected: includeToday,
                onSelected: (v) => setState(() => includeToday = v),
              ),
          ]),
          Row(children: [
            FilterChip(label: const Text('Compare'), selected: compare, onSelected: _setCompare),
            const SizedBox(width: 8),
            if (compare)
              Expanded(
                child: PopupMenuButton<CompareTo>(
                  tooltip: 'Change what to compare with',
                  initialValue: compareTo,
                  onSelected: _setCompareTo,
                  itemBuilder: (_) => [
                    for (final c in CompareTo.values) PopupMenuItem(value: c, child: Text(compareLabels[c]!)),
                  ],
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 6),
                    child: Row(children: [
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text('vs ${compareTo == CompareTo.custom ? 'custom range' : compareLabels[compareTo]!.toLowerCase()}',
                              style: theme.textTheme.bodyMedium),
                          Text(_range(baseRange), style: theme.textTheme.bodySmall),
                        ]),
                      ),
                      const Icon(Icons.arrow_drop_down),
                    ]),
                  ),
                ),
              ),
            if (compare)
              IconButton.outlined(
                tooltip: byChange ? 'Ordered by % change. Tap to order by average' : 'Order by % change',
                isSelected: byChange,
                icon: const Icon(Icons.percent),
                onPressed: () => _setByChange(!byChange),
              ),
          ]),
          const SizedBox(height: 8),
          if (loading) const LinearProgressIndicator(),
          if (error != null)
            Card(
              color: theme.colorScheme.errorContainer,
              child: ListTile(leading: const Icon(Icons.error), title: Text(error!)),
            ),
          if (!loading && error == null && ranked.isEmpty)
            const Padding(
              padding: EdgeInsets.all(32),
              child: Center(child: Text('No data for this range yet.')),
            ),
          for (var i = 0; i < ranked.length; i++)
            _PlayerTile(
              rank: i + 1,
              stats: ranked[i],
              range: r,
              maxAverage: maxAverage,
              compare: compare,
              baseline: baseline[playerKey(ranked[i].player)],
            ),
          if (fetchedAt != null)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: Text(
                'Average per logged day. Updated ${TimeOfDay.fromDateTime(fetchedAt!).format(context)} · '
                '${entries.length} rows',
                style: theme.textTheme.bodySmall,
                textAlign: TextAlign.center,
              ),
            ),
        ]),
      ),
    );
  }
}

String _d(DateTime d) => '${d.day}.${d.month.toString().padLeft(2, '0')}.${d.year}';

String _range(DayRange r) =>
    r.lengthDays == 1 ? _d(r.start) : '${_d(r.start)} – ${_d(r.end)} · ${r.lengthDays} days';

/// "↓ 12% better" / "↑ 8% worse". Less screen time is always better, whichever way the list is sorted.
class _Change extends StatelessWidget {
  final double? percent;
  const _Change(this.percent);

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final dark = theme.brightness == Brightness.dark;
    final n = percent?.round();
    final (text, color) = switch (n) {
      null => ('no earlier data', theme.colorScheme.onSurfaceVariant),
      0 => ('no change', theme.colorScheme.onSurfaceVariant),
      < 0 => ('↓ ${-n}% better', dark ? Colors.green.shade300 : Colors.green.shade800),
      _ => ('↑ $n% worse', theme.colorScheme.error),
    };
    return Text(text, style: theme.textTheme.bodySmall?.copyWith(color: color, fontWeight: FontWeight.w600));
  }
}

class _PlayerTile extends StatelessWidget {
  final int rank;
  final PlayerStats stats;
  final double maxAverage; // highest in the list, fills the bar
  final DayRange range;
  final bool compare;
  final PlayerStats? baseline;
  const _PlayerTile({
    required this.rank,
    required this.stats,
    required this.range,
    required this.maxAverage,
    required this.compare,
    required this.baseline,
  });

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final coverage = stats.daysLogged / range.lengthDays;
    const medals = ['🥇', '🥈', '🥉'];
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: () => showModalBottomSheet(
          context: context,
          showDragHandle: true,
          builder: (_) => _PlayerDetail(stats: stats, range: range, compare: compare, baseline: baseline),
        ),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          child: Row(children: [
            SizedBox(
              width: 40,
              child: Text(rank <= 3 ? medals[rank - 1] : '$rank',
                  textAlign: TextAlign.center, style: theme.textTheme.titleLarge),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  Flexible(child: Text(stats.player, style: theme.textTheme.titleMedium, overflow: TextOverflow.ellipsis)),
                  const SizedBox(width: 6),
                  if (stats.sources.any((s) => s.startsWith('ios')))
                    const Icon(Icons.phone_iphone, size: 14)
                  else
                    const Icon(Icons.phone_android, size: 14),
                ]),
                const SizedBox(height: 4),
                ClipRRect(
                  borderRadius: BorderRadius.circular(4),
                  child: LinearProgressIndicator(
                    value: maxAverage == 0 ? 0 : stats.averageMinutes / maxAverage,
                    minHeight: 8,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  '${stats.daysLogged}/${range.lengthDays} days logged'
                  '${coverage < 0.5 && range.lengthDays > 1 ? ' · few days' : ''}',
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: coverage < 0.5 && range.lengthDays > 1 ? theme.colorScheme.error : null,
                  ),
                ),
              ]),
            ),
            const SizedBox(width: 12),
            Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
              Text(fmtMinutes(stats.averageMinutes),
                  style: theme.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.bold)),
              Text('per day', style: theme.textTheme.bodySmall),
              if (compare) _Change(percentChange(stats, baseline)),
            ]),
          ]),
        ),
      ),
    );
  }
}

class _PlayerDetail extends StatelessWidget {
  final PlayerStats stats;
  final DayRange range;
  final bool compare;
  final PlayerStats? baseline;
  const _PlayerDetail({required this.stats, required this.range, required this.compare, required this.baseline});

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final days = stats.perDay.keys.toList()..sort((a, b) => b.compareTo(a));
    final maxM = stats.worstDay == 0 ? 1 : stats.worstDay;
    return SafeArea(
      child: ListView(padding: const EdgeInsets.fromLTRB(16, 0, 16, 16), shrinkWrap: true, children: [
        Text(stats.player, style: theme.textTheme.headlineSmall),
        const SizedBox(height: 4),
        Text('Average ${fmtMinutes(stats.averageMinutes)} · best ${fmtMinutes(stats.bestDay)} · '
            'worst ${fmtMinutes(stats.worstDay)} · total ${fmtMinutes(stats.totalMinutes)}'),
        if (compare) ...[
          const SizedBox(height: 4),
          if (baseline != null)
            Text('Before: average ${fmtMinutes(baseline!.averageMinutes)} (${baseline!.daysLogged} days logged)'),
          _Change(percentChange(stats, baseline)),
        ],
        const SizedBox(height: 12),
        for (final d in days)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 3),
            child: Row(children: [
              SizedBox(width: 90, child: Text(_d(d))),
              Expanded(
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(4),
                  child: LinearProgressIndicator(value: stats.perDay[d]! / maxM, minHeight: 10),
                ),
              ),
              SizedBox(width: 70, child: Text(fmtMinutes(stats.perDay[d]!), textAlign: TextAlign.right)),
            ]),
          ),
      ]),
    );
  }
}
