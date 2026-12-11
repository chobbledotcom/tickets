{
  lib,
  pkgs,
}:

let
  pin = builtins.fromJSON (builtins.readFile ./desktop-deno.json);
  targetBySystem = {
    x86_64-linux = "x86_64-unknown-linux-gnu";
    aarch64-linux = "aarch64-unknown-linux-gnu";
    x86_64-darwin = "x86_64-apple-darwin";
    aarch64-darwin = "aarch64-apple-darwin";
  };
  system = pkgs.stdenv.hostPlatform.system;
  target = targetBySystem.${system};
  archive = pkgs.fetchurl {
    url = "https://github.com/denoland/deno/releases/download/v${pin.version}/deno-${target}.zip";
    sha256 = pin.targets.${target};
  };
  desktopDeno = pkgs.stdenv.mkDerivation {
    pname = "deno-desktop-bin";
    version = pin.version;
    src = archive;
    dontUnpack = true;
    nativeBuildInputs = [ pkgs.unzip ] ++ lib.optionals pkgs.stdenv.isLinux [ pkgs.autoPatchelfHook ];
    buildInputs = lib.optionals pkgs.stdenv.isLinux [ pkgs.stdenv.cc.cc.lib ];
    installPhase = ''
      mkdir -p "$out/bin"
      unzip -q "$src" -d "$out/bin"
      chmod +x "$out/bin/deno"
    '';
  };
  desktopFhs = pkgs.buildFHSEnv {
    name = "tickets-desktop-fhs";
    runScript = "bash";
    targetPkgs =
      desktopPkgs: with desktopPkgs; [
        cairo
        glib
        glib-networking
        gtk3
        libsoup_3
        webkitgtk_4_1
      ];
  };
  linuxLibPath = lib.optionalString pkgs.stdenv.isLinux (
    lib.makeLibraryPath [ pkgs.stdenv.cc.cc.lib ]
  );
  mkDesktopPackage =
    root:
    let
      depsSrc = lib.fileset.toSource {
        inherit root;
        fileset = lib.fileset.unions [
          (root + "/deno.json")
          (root + "/deno.lock")
          (root + "/e2e-payments/deno.json")
          (root + "/scripts/ci/deno-install.sh")
          (root + "/scripts/cleanup.ts")
          (root + "/scripts/guides/remove-tree.ts")
          (root + "/scripts/normalize-deno-cache.ts")
          (root + "/scripts/not-found.ts")
          (root + "/src/shared/validation/guard.ts")
        ];
      };
      appSrc = lib.fileset.toSource {
        inherit root;
        fileset = lib.fileset.unions [
          (root + "/deno.json")
          (root + "/deno.lock")
          (root + "/e2e-payments/deno.json")
          (root + "/scripts")
          (root + "/src")
        ];
      };
      denoDeps = pkgs.stdenvNoCC.mkDerivation {
        name = "tickets-desktop-deno-deps-${pin.version}-${target}";
        src = depsSrc;
        nativeBuildInputs = [
          pkgs.bash
          pkgs.cacert
          desktopDeno
        ];
        outputHashAlgo = "sha256";
        outputHashMode = "recursive";
        outputHash = pin.depsHashes.${target} or lib.fakeHash;
        buildPhase = ''
          export HOME="$TMPDIR"
          export DENO_DIR="$out"
          export DENO_NO_UPDATE_CHECK="1"
          export SSL_CERT_FILE="${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt"
          mkdir -p "$out"
          bash scripts/ci/deno-install.sh
          printf 'export {};\n' > "$TMPDIR/stub.ts"
          deno desktop --no-check --frozen --output "$TMPDIR/stub" "$TMPDIR/stub.ts"
          deno run --frozen --cached-only --allow-read="$out" --allow-write="$out" \
            scripts/normalize-deno-cache.ts "$out"
        '';
        dontInstall = true;
        dontFixup = true;
      };
      desktopEntry = ''
        [Desktop Entry]
        Type=Application
        Name=Tickets
        Exec=$out/bin/tickets
        Icon=com.chobbledotcom.tickets
        StartupWMClass=com.chobbledotcom.tickets
        Categories=Office;Utility;
      '';
    in
    pkgs.stdenv.mkDerivation {
      pname = "tickets-desktop";
      version = (builtins.fromJSON (builtins.readFile (root + "/deno.json"))).version;
      src = appSrc;
      nativeBuildInputs = [
        pkgs.bash
        desktopDeno
      ];
      dontPatchELF = true;
      dontStrip = true;
      buildPhase = ''
        export HOME="$TMPDIR"
        export DENO_DIR="$TMPDIR/deno-dir"
        export DENO_DESKTOP_DIR="$DENO_DIR"
        export DENO_DESKTOP_BIN="${desktopDeno}/bin/deno"
        export DENO_DESKTOP_OFFLINE="1"
        ${lib.optionalString pkgs.stdenv.isLinux ''export LD_LIBRARY_PATH="${linuxLibPath}''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"''}
        cp -a "${denoDeps}" "$DENO_DIR"
        chmod -R u+w "$DENO_DIR"
        deno task build:desktop
      '';
      installPhase =
        ''
          mkdir -p "$out/bin" "$out/libexec"
          cp -R dist/desktop/tickets "$out/libexec/tickets"
        ''
        + (
          if pkgs.stdenv.isLinux then
            ''
              cat > "$out/bin/tickets" <<EOF
              #!/usr/bin/env sh
              exec ${desktopFhs}/bin/tickets-desktop-fhs -c 'exec "\$@"' -- "$out/libexec/tickets/tickets" "\$@"
              EOF
              chmod +x "$out/bin/tickets"
              install -Dm644 dist/desktop/icons/tickets.png \
                "$out/share/icons/hicolor/512x512/apps/com.chobbledotcom.tickets.png"
              install -Dm644 /dev/stdin \
                "$out/share/applications/com.chobbledotcom.tickets.desktop" <<EOF
              ${desktopEntry}EOF
            ''
          else
            ''
              cat > "$out/bin/tickets" <<EOF
              #!/usr/bin/env sh
              exec "$out/libexec/tickets/tickets" "\$@"
              EOF
              chmod +x "$out/bin/tickets"
            ''
        );
      meta = {
        description = "Tickets reservation desktop application";
        license = lib.licenses.agpl3Only;
        mainProgram = "tickets";
        platforms = builtins.attrNames targetBySystem;
      };
    };
in
{
  inherit
    desktopDeno
    desktopFhs
    mkDesktopPackage
    pin
    target
    ;
}
