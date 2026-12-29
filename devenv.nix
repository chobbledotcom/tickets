{
  inputs,
  pkgs,
  lib,
  config,
  ...
}:

let
  # Deno stays at the supported Bunny runtime floor.
  rawDeno = (import inputs.nixpkgs-deno { system = pkgs.stdenv.hostPlatform.system; }).deno;
  # Native npm addons (sharp, @parcel/watcher) dlopen libstdc++.so.6 with no
  # RPATH. Add libstdc++.so.6 to deno as a NEEDED library so deno loads it
  # from its own RUNPATH, and the shell never exports LD_LIBRARY_PATH over
  # the host devenv CLI's C++ runtime.
  deno =
    if pkgs.stdenv.isLinux then
      pkgs.runCommand "deno-${rawDeno.version}" {
        nativeBuildInputs = [ pkgs.patchelf ];
        meta = rawDeno.meta;
      } ''
        mkdir -p "$out/bin"
        cp "${rawDeno}/bin/deno" "$out/bin/deno"
        chmod u+w "$out/bin/deno"
        patchelf --add-needed libstdc++.so.6 "$out/bin/deno"
        chmod u-w "$out/bin/deno"
        for dir in lib share; do
          if [ -d "${rawDeno}/$dir" ]; then
            ln -s "${rawDeno}/$dir" "$out/$dir"
          fi
        done
      ''
    else
      rawDeno;
  browserTools = config.ticketsBrowserTools && pkgs.stdenv.isLinux;
  modelTools = config.ticketsModelTools;
  checkTools = with pkgs; [
    biome
    curl
    git
    jq
    openssl
    util-linux
  ];

  apalacheArchive = pkgs.fetchurl {
    url = "https://github.com/apalache-mc/apalache/releases/download/v0.62.1/apalache-0.62.1.tgz";
    sha256 = "93fef2f381d30465eff906a2d6afa3358cb2c9adf6a8aad3bec0ded4f45432bb";
  };
  apalacheJar = pkgs.runCommand "apalache-0.62.1.jar" {
    nativeBuildInputs = [ pkgs.gnutar pkgs.gzip ];
  } ''
    tar -xOzf ${apalacheArchive} apalache-0.62.1/lib/apalache.jar > "$out"
  '';
  apalache = pkgs.writeShellScriptBin "apalache-mc" ''
    exec ${pkgs.jre}/bin/java -jar ${apalacheJar} "$@"
  '';

  precommitHook = pkgs.writeShellApplication {
    name = "tickets-precommit-hook";
    runtimeInputs = [ deno apalache ] ++ checkTools;
    text = builtins.readFile ./scripts/devenv/precommit.sh;
  };

  shellSetup = pkgs.replaceVars ./scripts/devenv/shell.sh {
    deno = "${deno}/bin/deno";
    denoVersion = "2.5.6";
    chromium = lib.optionalString browserTools "${pkgs.chromium}/bin/chromium";
  };
in
{
  imports = [
    ./nix/container.nix
    ./nix/desktop.nix
  ];

  options.ticketsBrowserTools = lib.mkOption {
    type = lib.types.bool;
    default = true;
    description = "Include Chromium for browser tests.";
  };

  options.ticketsModelTools = lib.mkOption {
    type = lib.types.bool;
    default = true;
    description = "Include Apalache and Java for the machine safety models.";
  };

  config = {
    # CI runs each check itself, so the commit-time Git hook must not run. Every
    # shell entry otherwise runs `deno task precommit` before the command.
    profiles.ci.module = {
      ticketsBrowserTools = false;
      ticketsDesktopTools = false;
      ticketsModelTools = false;
      git-hooks.enable = false;
    };

    # The browser-contract job needs Chromium, and like the ci profile it
    # must not run the commit-time Git hook.
    profiles.browser.module = {
      ticketsBrowserTools = true;
      ticketsDesktopTools = false;
      ticketsModelTools = false;
      git-hooks.enable = false;
    };

    # Only `deno task verify:models` runs Apalache. Its CI step uses this
    # profile, so no other CI job downloads Apalache and Java.
    profiles.models.module = {
      ticketsBrowserTools = false;
      ticketsDesktopTools = false;
      git-hooks.enable = false;
    };

    languages.deno = {
      enable = true;
      package = deno;
    };

    packages =
      checkTools
      ++ lib.optionals (!config.container.isBuilding) (
        [ pkgs.gh ]
        ++ lib.optionals modelTools [ apalache ]
        ++ lib.optionals browserTools [ pkgs.chromium pkgs.ffmpeg ]
      );

    scripts.pc.exec = ''exec deno task precommit "$@"'';

    git-hooks.hooks.precommit = {
      enable = true;
      entry = "${precommitHook}/bin/tickets-precommit-hook";
      pass_filenames = false;
    };

    # The devenv task `devenv:git-hooks:run` executes `prek run -a` — the
    # whole `deno task precommit` — on every shell entry, which takes up to
    # 24 minutes on this tree. The commit-time Git hook and CI already run
    # the precommit, so shell entry never needs it. A `status` command that
    # exits 0 tells the task runner the hook run is already satisfied, so the
    # entry task skips without disabling the hooks themselves. The check runs
    # only where the git-hooks module defines the task: the ci profile turns
    # the module off, and a status-only leftover task there would fail to
    # evaluate.
    tasks = lib.mkIf config.git-hooks.enable {
      "devenv:git-hooks:run".status = "exit 0";
    };

    enterShell = "source ${shellSetup}";
  };
}
