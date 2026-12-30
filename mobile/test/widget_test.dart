import 'package:flutter_test/flutter_test.dart';
import 'package:pangkas_mobile/main.dart';

void main() {
  test('WebView supports bundled scripts and fonts', () {
    expect(mime['js'], 'text/javascript');
    expect(mime['woff2'], 'font/woff2');
  });
}
