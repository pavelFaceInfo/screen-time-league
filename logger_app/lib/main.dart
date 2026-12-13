import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

/// Baked in at build time:  flutter build apk --dart-define=ENDPOINT=https://script.google.com/macros/s/…/exec --dart-define=TOKEN=…
const kDefaultEndpoint = String.fromEnvironment('ENDPOINT');
const kDefaultToken = String.fromEnvironment('TOKEN');

const _channel = MethodChannel('screentime');

void main() => runApp(const LoggerApp());

class LoggerApp extends StatelessWidget {
  const LoggerApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Screen Time Logger',
      theme: ThemeData(colorSchemeSeed: Colors.indigo, useMaterial3: true),
      darkTheme: ThemeData(colorSchemeSeed: Colors.indigo, brightness: Brightness.dark, useMaterial3: true),
      home: const HomePage(),
    );
  }
}

class Day {
  final DateTime date;
  final int minutes, unlockedMinutes, screenOnMinutes, unlocks;
  final bool complete, partial, sent;
  Day.fromMap(Map m)
      : date = DateTime.parse(m['date'] as String),
        minutes = m['minutes'] as int,
        unlockedMinutes = m['unlockedMinutes'] as int,
        screenOnMinutes = m['screenOnMinutes'] as int,
        unlocks = m['unlocks'] as int,
        complete = m['complete'] as bool,
        partial = m['partial'] as bool,
        sent = m['sent'] as bool;
}

String fmtMinutes(int m) => m >= 60 ? '${m ~/ 60}h ${m % 60}m' : '${m}m';

const _weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
String fmtDay(DateTime d, int index) =>
    index == 0 ? 'Today' : index == 1 ? 'Yesterday' : '${_weekdays[d.weekday - 1]} ${d.day}/${d.month}';

class HomePage extends StatefulWidget {
  const HomePage({super.key});
  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> with WidgetsBindingObserver {
  Map config = {};
  bool? hasAccess;
  bool batteryOk = true;
  List<Day> days = [];
  bool syncing = false;
  String? error;

  String get player => (config['player'] as String?) ?? '';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _init();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Coming back from the Usage access settings screen.
    if (state == AppLifecycleState.resumed) _refresh(syncAfter: true);
  }

  Future<void> _init() async {
    final c = await _channel.invokeMapMethod<String, dynamic>('getConfig') ?? {};
    if ((c['endpoint'] as String? ?? '').isEmpty && kDefaultEndpoint.isNotEmpty) {
      await _channel.invokeMethod('saveConfig', {'endpoint': kDefaultEndpoint, 'token': kDefaultToken});
    }
    await _refresh(syncAfter: true);
  }

  Future<void> _refresh({bool syncAfter = false}) async {
    try {
      final c = await _channel.invokeMapMethod<String, dynamic>('getConfig') ?? {};
      final access = await _channel.invokeMethod<bool>('hasUsageAccess') ?? false;
      final battery = await _channel.invokeMethod<bool>('isIgnoringBatteryOptimizations') ?? true;
      List<Day> d = [];
      if (access) {
        final raw = await _channel.invokeListMethod<Map>('getDays', {'count': 8}) ?? [];
        d = raw.map(Day.fromMap).toList();
      }
      if (!mounted) return;
      setState(() {
        config = c;
        hasAccess = access;
        batteryOk = battery;
        days = d;
        error = null;
      });
      if (syncAfter && access && player.isNotEmpty) _sync(quiet: true);
    } on PlatformException catch (e) {
      setState(() => error = e.message);
    }
  }

  Future<void> _sync({bool quiet = false}) async {
    if (syncing) return;
    setState(() => syncing = true);
    final r = await _channel.invokeMapMethod<String, dynamic>('syncNow') ?? {};
    if (!mounted) return;
    setState(() => syncing = false);
    await _refresh();
    if (!mounted) return;
    if (!quiet || r['ok'] != true) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(r['message'] as String? ?? '?')));
    }
  }

  Future<void> _editSettings({bool nameOnly = false}) async {
    final name = TextEditingController(text: player);
    final endpoint = TextEditingController(text: config['endpoint'] as String? ?? '');
    final token = TextEditingController(text: config['token'] as String? ?? '');
    final saved = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(nameOnly ? 'Who are you?' : 'Settings'),
        content: SingleChildScrollView(
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            TextField(
              controller: name,
              autofocus: true,
              textCapitalization: TextCapitalization.words,
              decoration: const InputDecoration(
                labelText: 'Player name',
                helperText: 'Shown in the ranking. Use the same name on every device.',
              ),
            ),
            if (!nameOnly) ...[
              const SizedBox(height: 16),
              TextField(controller: endpoint, decoration: const InputDecoration(labelText: 'Web app URL (…/exec)')),
              TextField(controller: token, decoration: const InputDecoration(labelText: 'Token')),
              const SizedBox(height: 12),
              Text('Device id: ${config['device'] ?? ''}', style: Theme.of(ctx).textTheme.bodySmall),
            ],
          ]),
        ),
        actions: [
          if (!nameOnly) TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Save')),
        ],
      ),
    );
    if (saved != true || name.text.trim().isEmpty) return;
    await _channel.invokeMethod('saveConfig', {
      'player': name.text.trim(),
      if (!nameOnly) 'endpoint': endpoint.text.trim(),
      if (!nameOnly) 'token': token.text.trim(),
    });
    await _refresh(syncAfter: true);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final lastSync = (config['lastSyncAt'] as int?) ?? 0;
    final missingEndpoint = (config['endpoint'] as String? ?? '').isEmpty;

    return Scaffold(
      appBar: AppBar(
        title: Text(player.isEmpty ? 'Screen Time Logger' : player),
        actions: [IconButton(icon: const Icon(Icons.settings), onPressed: () => _editSettings())],
      ),
      body: hasAccess == null
          ? const Center(child: CircularProgressIndicator())
          : RefreshIndicator(
              onRefresh: () => _sync(),
              child: ListView(padding: const EdgeInsets.all(16), children: [
                if (error != null) _Banner(icon: Icons.error, text: error!, color: theme.colorScheme.errorContainer),
                if (player.isEmpty)
                  _ActionCard(
                    icon: Icons.person,
                    title: 'Set your player name',
                    body: 'Your screen time is logged under this name in the shared sheet.',
                    button: 'Set name',
                    onPressed: () => _editSettings(nameOnly: true),
                  ),
                if (missingEndpoint)
                  _ActionCard(
                    icon: Icons.link,
                    title: 'Server not configured',
                    body: 'Enter the web app URL and token you got from the organiser.',
                    button: 'Open settings',
                    onPressed: () => _editSettings(),
                  ),
                if (hasAccess == false)
                  _ActionCard(
                    icon: Icons.lock_open,
                    title: 'Allow usage access',
                    body: 'Android only lets apps read screen on/off and unlock events with "Usage access". '
                        'Find "Screen Time Logger" in the list and turn it on. Nothing else is read or sent: '
                        'only daily totals.',
                    button: 'Open settings',
                    onPressed: () => _channel.invokeMethod('openUsageAccess'),
                  ),
                if (hasAccess == true && !batteryOk)
                  _ActionCard(
                    icon: Icons.battery_alert,
                    title: 'Optional: keep syncing in the background',
                    body: 'Some phones stop background work. Allowing this app to ignore battery optimisation '
                        'keeps the sheet up to date without opening the app (it uses almost no battery).',
                    button: 'Allow',
                    onPressed: () => _channel.invokeMethod('requestIgnoreBatteryOptimizations'),
                  ),
                if (days.isNotEmpty) _TodayCard(day: days.first),
                if (days.length > 1) ...[
                  const SizedBox(height: 8),
                  Text('Last days', style: theme.textTheme.titleMedium),
                  const SizedBox(height: 4),
                  ..._dayRows(theme),
                ],
                const SizedBox(height: 16),
                Row(children: [
                  Expanded(
                    child: Text(
                      lastSync == 0
                          ? 'Not synced yet'
                          : 'Last sync ${_ago(DateTime.fromMillisecondsSinceEpoch(lastSync))} · ${config['lastSyncMessage'] ?? ''}',
                      style: theme.textTheme.bodySmall,
                    ),
                  ),
                  FilledButton.icon(
                    onPressed: syncing || player.isEmpty || hasAccess != true ? null : () => _sync(),
                    icon: syncing
                        ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.cloud_upload),
                    label: const Text('Sync now'),
                  ),
                ]),
                const SizedBox(height: 8),
                Text(
                  'Screen time = time spent in apps (home screen not counted), like Digital Wellbeing. '
                  'Syncs automatically every few hours; '
                  'each finished day is sent once more after midnight.',
                  style: theme.textTheme.bodySmall,
                ),
              ]),
            ),
    );
  }

  List<Widget> _dayRows(ThemeData theme) {
    final past = days.skip(1).toList();
    final maxM = past.fold<int>(1, (a, d) => d.minutes > a ? d.minutes : a);
    return [
      for (var i = 0; i < past.length; i++)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: Row(children: [
            SizedBox(width: 84, child: Text(fmtDay(past[i].date, i + 1))),
            Expanded(
              child: past[i].complete
                  ? ClipRRect(
                      borderRadius: BorderRadius.circular(4),
                      child: LinearProgressIndicator(value: past[i].minutes / maxM, minHeight: 10),
                    )
                  : Text('no data kept by Android', style: theme.textTheme.bodySmall),
            ),
            SizedBox(
              width: 72,
              child: Text(past[i].complete ? fmtMinutes(past[i].minutes) : '—', textAlign: TextAlign.right),
            ),
            SizedBox(
              width: 24,
              child: past[i].sent
                  ? Icon(Icons.cloud_done, size: 16, color: theme.colorScheme.primary)
                  : const SizedBox.shrink(),
            ),
          ]),
        ),
    ];
  }

  String _ago(DateTime t) {
    final d = DateTime.now().difference(t);
    if (d.inMinutes < 1) return 'just now';
    if (d.inHours < 1) return '${d.inMinutes} min ago';
    if (d.inDays < 1) return '${d.inHours} h ago';
    return '${d.inDays} d ago';
  }
}

class _TodayCard extends StatelessWidget {
  final Day day;
  const _TodayCard({required this.day});

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('Today so far', style: t.labelLarge),
          Text(fmtMinutes(day.minutes), style: t.displayMedium?.copyWith(fontWeight: FontWeight.bold)),
          const SizedBox(height: 4),
          Text('In apps · unlocked ${fmtMinutes(day.unlockedMinutes)} · screen on ${fmtMinutes(day.screenOnMinutes)} · '
              '${day.unlocks} unlocks',
              style: t.bodyMedium),
        ]),
      ),
    );
  }
}

class _ActionCard extends StatelessWidget {
  final IconData icon;
  final String title, body, button;
  final VoidCallback onPressed;
  const _ActionCard(
      {required this.icon, required this.title, required this.body, required this.button, required this.onPressed});

  @override
  Widget build(BuildContext context) {
    return Card(
      color: Theme.of(context).colorScheme.secondaryContainer,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(icon),
            const SizedBox(width: 8),
            Expanded(child: Text(title, style: Theme.of(context).textTheme.titleMedium)),
          ]),
          const SizedBox(height: 8),
          Text(body),
          const SizedBox(height: 8),
          Align(alignment: Alignment.centerRight, child: FilledButton(onPressed: onPressed, child: Text(button))),
        ]),
      ),
    );
  }
}

class _Banner extends StatelessWidget {
  final IconData icon;
  final String text;
  final Color color;
  const _Banner({required this.icon, required this.text, required this.color});
  @override
  Widget build(BuildContext context) =>
      Card(color: color, child: ListTile(leading: Icon(icon), title: Text(text)));
}
