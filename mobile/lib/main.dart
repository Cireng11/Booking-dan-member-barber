import 'dart:io';

import 'package:file_selector/file_selector.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

void main() => runApp(
  const MaterialApp(debugShowCheckedModeBanner: false, home: BarberApp()),
);

const mime = {
  'js': 'text/javascript',
  'css': 'text/css',
  'html': 'text/html',
  'svg': 'image/svg+xml',
  'png': 'image/png',
  'woff2': 'font/woff2',
  'webmanifest': 'application/manifest+json',
};
Future<void> serve(HttpRequest req) async {
  final path =
      ['/', '/owner', '/kasir', '/login', '/sys-admin'].contains(req.uri.path)
      ? '/index.html'
      : req.uri.path;
  final type = mime[path.split('.').last];
  try {
    final host = req.headers.host;
    if (type == null ||
        req.method != 'GET' ||
        (host != '127.0.0.1' && host != '127.0.0.1:38429') ||
        !RegExp(r'^/(assets/)?[a-zA-Z0-9_.-]+$').hasMatch(path)) {
      req.response.statusCode = 404;
      return;
    }
    final data = await rootBundle.load('webapp$path');
    req.response.headers.set('Content-Type', type);
    req.response.headers.set('Cache-Control', 'no-store');
    req.response.add(
      data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes),
    );
  } catch (_) {
    req.response.statusCode = 404;
  } finally {
    await req.response.close();
  }
}

class BarberApp extends StatefulWidget {
  const BarberApp({super.key});
  @override
  State<BarberApp> createState() => _BarberState();
}

class _BarberState extends State<BarberApp> {
  HttpServer? server;
  WebViewController? controller;
  bool failed = false;
  @override
  void initState() {
    super.initState();
    open();
  }

  Future<void> open() async {
    try {
      const url = String.fromEnvironment('PWA_URL');
      Uri origin;
      if (url.isEmpty) {
        server ??= await HttpServer.bind(InternetAddress.loopbackIPv4, 38429)
          ..listen(serve);
        const startPath = String.fromEnvironment(
          'START_PATH',
          defaultValue: '/',
        );
        origin = Uri.parse('http://127.0.0.1:38429$startPath');
      } else {
        origin = Uri.parse(url);
        if (origin.scheme != 'https') throw ArgumentError('Gunakan HTTPS');
      }
      final web = WebViewController(
        onPermissionRequest: (request) async {
          if (request.types.length == 1 &&
              request.types.contains(WebViewPermissionResourceType.camera) &&
              (!Platform.isAndroid ||
                  await Permission.camera.request().isGranted)) {
            await request.grant();
          } else {
            await request.deny();
          }
        },
      );
      await web.setJavaScriptMode(JavaScriptMode.unrestricted);
      await web.setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (r) async {
            final u = Uri.tryParse(r.url);
            if (u != null &&
                u.scheme == origin.scheme &&
                u.host == origin.host &&
                u.port == origin.port) {
              return NavigationDecision.navigate;
            }
            if (u?.scheme == 'https' &&
                (u?.host == 'wa.me' ||
                    [
                      'maps.app.goo.gl',
                      'maps.google.com',
                      'maps.google.co.id',
                    ].contains(u?.host) ||
                    ([
                          'www.google.com',
                          'google.com',
                          'google.co.id',
                          'www.google.co.id',
                          'goo.gl',
                        ].contains(u?.host) &&
                        RegExp(r'^/maps(/|$)').hasMatch(u!.path)))) {
              await launchUrl(u!, mode: LaunchMode.externalApplication);
            }
            return NavigationDecision.prevent;
          },
          onWebResourceError: (error) {
            if (mounted && error.isForMainFrame == true) {
              setState(() => failed = true);
            }
          },
        ),
      );
      final platform = web.platform;
      if (platform is AndroidWebViewController) {
        await platform.setOnShowFileSelector((_) async {
          final file = await openFile(
            acceptedTypeGroups: [
              const XTypeGroup(
                label: 'Logo',
                mimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
              ),
            ],
          );
          return file == null ? [] : [Uri.file(file.path).toString()];
        });
      }
      await web.loadRequest(origin);
      if (mounted) setState(() => controller = web);
    } catch (_) {
      if (mounted) setState(() => failed = true);
    }
  }

  @override
  void dispose() {
    server?.close(force: true);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: false,
    onPopInvokedWithResult: (didPop, _) async {
      if (didPop) return;
      final web = controller;
      if (web != null && await web.canGoBack()) {
        await web.goBack();
      } else {
        await SystemNavigator.pop();
      }
    },
    child: Scaffold(
      backgroundColor: const Color(0xfffaf9f6),
      body: SafeArea(
        child: failed
            ? Center(
                child: FilledButton(
                  onPressed: () {
                    setState(() => failed = false);
                    open();
                  },
                  child: const Text('Gagal memuat. Coba lagi'),
                ),
              )
            : controller == null
            ? const Center(child: CircularProgressIndicator())
            : WebViewWidget(controller: controller!),
      ),
    ),
  );
}
