import 'package:flutter_test/flutter_test.dart';
import 'package:screentime_logger/main.dart';

void main() {
  test('fmtMinutes', () {
    expect(fmtMinutes(47), '47m');
    expect(fmtMinutes(60), '1h 0m');
    expect(fmtMinutes(323), '5h 23m');
  });
}
