{
  config,
  lib,
  pkgs,
  ...
}:

let
  desktop = import ./desktop-lib.nix { inherit lib pkgs; };
  denoDesktop = pkgs.writeShellScriptBin "deno-desktop" ''
    export DENO_DIR="''${DENO_DESKTOP_DIR:-''${XDG_CACHE_HOME:-$HOME/.cache}/deno-desktop}"
    exec ${desktop.desktopDeno}/bin/deno "$@"
  '';
  startDesktop = pkgs.writeShellScriptBin "start-desktop" (
    if pkgs.stdenv.isLinux then
      ''
        exec ${desktop.desktopFhs}/bin/tickets-desktop-fhs \
          -c 'exec "$@"' -- \
          "$PWD/dist/desktop/tickets/tickets" "$@"
      ''
    else
      ''
        exec "$PWD/dist/desktop/tickets/tickets" "$@"
      ''
  );
in
{
  options.ticketsDesktopTools = lib.mkOption {
    type = lib.types.bool;
    default = true;
    description = "Include the pinned Deno desktop toolchain and launcher.";
  };

  config = lib.mkIf (config.ticketsDesktopTools && !config.container.isBuilding) {
    packages = [
      denoDesktop
      startDesktop
    ];
  };
}
