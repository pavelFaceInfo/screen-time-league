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
    final ranked = rank(entries, r, lowestWins: lowestWins);
    final theme = Theme.of(context);
    final rangeText = r.lengthDays == 1 ? _d(r.start) : '${_d(r.start)} – ${_d(r.end)} · ${r.lengthDays} days';

    return Scaffold(
      appBar: AppBar(
        title: const Text('Clasament Screen Time'),
        actions: [
          IconButton(
            tooltip: lowestWins ? 'Least screen time ranks first' : 'Most screen time ranks first',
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
            Expanded(child: Text(rangeText, style: theme.textTheme.bodyMedium)),
            if (preset != Preset.custom && preset != Preset.yesterday && preset != Preset.lastMonth)
              FilterChip(
                label: const Text('incl. today'),
                selected: includeToday,
                onSelected: (v) => setState(() => includeToday = v),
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
            _PlayerTile(rank: i + 1, stats: ranked[i], range: r, best: ranked.first, worst: ranked.last),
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

class _PlayerTile extends StatelessWidget {
  final int rank;
  final PlayerStats stats, best, worst;
  final DayRange range;
  const _PlayerTile(
      {required this.rank, required this.stats, required this.range, required this.best, required this.worst});

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final maxAvg = [best.averageMinutes, worst.averageMinutes].reduce((a, b) => a > b ? a : b);
    final coverage = stats.daysLogged / range.lengthDays;
    const medals = ['🥇', '🥈', '🥉'];
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: () => showModalBottomSheet(
          context: context,
          showDragHandle: true,
          builder: (_) => _PlayerDetail(stats: stats, range: range),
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
                    value: maxAvg == 0 ? 0 : stats.averageMinutes / maxAvg,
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
  const _PlayerDetail({required this.stats, required this.range});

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
