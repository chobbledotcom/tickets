{
  description = "Tickets desktop application package (use devenv.nix for the dev shell)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/3e41b24abd260e8f71dbe2f5737d24122f972158";
  };

  outputs =
    { nixpkgs, ... }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      eachSystem = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = eachSystem (
        pkgs:
        let
          desktop = import ./nix/desktop-lib.nix {
            inherit pkgs;
            lib = nixpkgs.lib;
          };
          pkg = desktop.mkDesktopPackage ./.;
        in
        {
          default = pkg;
          tickets-desktop = pkg;
        }
      );
    };
}
