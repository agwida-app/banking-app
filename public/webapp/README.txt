Flutter web build of the app (agwida-app/banking-app-native, flutter_app/),
served at app.bitaqatak.ly via middleware.js. Rebuild with:
  flutter build web --release --base-href /webapp/
and copy build/web here without canvaskit/ (loaded from gstatic), *.map, *.symbols.
