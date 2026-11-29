# Web-ready artifacts (full EVE app-path kernel, 2026-11-28)

Artifacts the Step 4 page (../web/) serves. Refreshed from vendor/build
after the app-path kernel additions (CONNMARK/ipset/physdev); this set
booted EVE in the browser, onboarded to Adam and ran the pushed nginx.

- unkernel.wasm        kernel bundle (UP + SMP patch, EVE config: see ../kernel-config-eve.fragment)
- alpine.erofs/.id     Alpine 3.24 distro image + id
- distros.json         distro index for the SDK
- kwdata.kwsparse.gz   data disk template (4 GiB sparse ext4)
- k3s binary: ../share/k3s (v1.37.2+k3s1 arm64, checksum-verified)

Serve these + the page from unkernel's web/ to boot in a browser; k3s run
recipe is scripts/k3s-ready.mjs (data disk, /var/lib/rancher bind,
--snapshotter=overlayfs).

The kernel's source: the `unkernel/` directory is its own repository
(gitignored here), pushed with the EVE kernel config commits to
https://github.com/zededa/eve-unkernel (upstream:
https://github.com/pithings/unkernel). To rebuild this bundle, clone it
into `unkernel/` and run `kernel/build.sh all` in the build container
(docker/run.sh), then copy the outputs here.
