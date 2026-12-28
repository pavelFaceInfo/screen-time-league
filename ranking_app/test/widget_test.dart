import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:screentime_league/main.dart';
import 'package:screentime_league/ranking.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  testWidgets('% button orders by change, and hides with Compare off', (tester) async {
    tester.view.physicalSize = const Size(400, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    SharedPreferences.setMockInitialValues({'endpoint': 'https://example.test/exec', 'token': 't'});

    Map<String, Object> row(String player, int daysAgo, int minutes) =>
        {'date': '${daysBefore(DateTime.now(), daysAgo)}'.substring(0, 10), 'player': player, 'minutes': minutes};
    final body = jsonEncode({
      'ok': true,
      // Ana has the lower average, Bo improved more.
      'rows': [row('Ana', 2, 110), row('Ana', 9, 100), row('Bo', 2, 150), row('Bo', 9, 200)],
    });
    final client = MockClient((_) async => http.Response(body, 200));

    await http.runWithClient(() async {
      await tester.pumpWidget(const LeagueApp());
      await tester.pumpAndSettle();
    }, () => client);

    double y(String player) => tester.getTopLeft(find.text(player)).dy;
    expect(find.text('↑ 10% worse'), findsOneWidget);
    expect(find.text('↓ 25% better'), findsOneWidget);
    expect(y('Ana'), lessThan(y('Bo')));

    await tester.tap(find.byIcon(Icons.percent));
    await tester.pumpAndSettle();
    expect(y('Bo'), lessThan(y('Ana')));
    expect((await SharedPreferences.getInstance()).getBool('byChange'), isTrue);

    await tester.tap(find.text('Compare'));
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.percent), findsNothing);
    expect(y('Ana'), lessThan(y('Bo')));
  });
}
