# Third-party notices

The MIT license in this repository applies to original project code. Third-party components remain subject to their own terms.

- Gradle Wrapper: [Gradle](https://github.com/gradle/gradle), [Apache License 2.0](licenses/Apache-2.0.txt). The included wrapper scripts and JAR bootstrap the Android build.
- The mobile shells use [Capacitor](https://github.com/ionic-team/capacitor) (MIT). Android also uses [Chaquopy](https://chaquo.com/chaquopy/) and Jakarta Mail for Android. See the Gradle dependency declarations and `android/app/requirements-android.txt`.
- The offline prototypes include JSZip (MIT or GPLv3), pako (MIT), Lucide and Feather icons (ISC / MIT). See the embedded notices. The photo placeholders are generated graphics.
- The React frontend uses npm packages listed in `package-lock.json`. Python requirements are in `requirements.txt`. Third-party names identify compatible services; their marks belong to their owners.
- The Windows release includes the Python runtime, bundled Python dependencies, PDFium and Microsoft WebView2 SDK redistributables. See the release license files. WebView2 Runtime is installed separately. PyInstaller is used with its bootloader exception.
- The fnOS build tool, Docker engine, Android SDK, Xcode, user account data, provider secrets and model weights for external services are not bundled in the source tree.
