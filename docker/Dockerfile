# Build environment for unkernel (kernel + toolchain) on a Linux host.
# unkernel's setup.sh requires: Zig 0.16, Node >= 24 (JSPI), clang >= 21
# with the wasm64 target, LLVM tools, kbuild deps, e2fsprogs.
FROM debian:trixie

ARG TARGETARCH
ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl gnupg lsb-release xz-utils \
    build-essential gcc make cmake ninja-build \
    flex bison bc m4 python3 git patch perl pkg-config \
    tar gzip bzip2 zstd e2fsprogs rsync file procps \
    && rm -rf /var/lib/apt/lists/*

# LLVM 22 (clang, lld, llvm tools) from apt.llvm.org
RUN curl -fsSL https://apt.llvm.org/llvm.sh -o /tmp/llvm.sh \
    && bash /tmp/llvm.sh 22 \
    && rm /tmp/llvm.sh \
    && for t in clang clang++ ld.lld lld llvm-ar llvm-nm llvm-objcopy \
        llvm-objdump llvm-ranlib llvm-readelf llvm-strip llvm-config; do \
        ln -sf "/usr/lib/llvm-22/bin/$t" "/usr/local/bin/$t"; done \
    && clang --version

# Node 24 (needs JSPI: WebAssembly.Suspending)
RUN curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/* \
    && node -e 'process.exit(typeof WebAssembly.Suspending === "function" ? 0 : 1)' \
    && npm install -g pnpm

# Zig 0.16.0
RUN case "$TARGETARCH" in \
      arm64) Z=zig-aarch64-linux-0.16.0 ;; \
      amd64) Z=zig-x86_64-linux-0.16.0 ;; \
      *) echo "unsupported arch $TARGETARCH" && exit 1 ;; \
    esac \
    && curl -fsSL "https://ziglang.org/download/0.16.0/$Z.tar.xz" -o /tmp/zig.tar.xz \
    && mkdir -p /opt/zig \
    && tar -xJf /tmp/zig.tar.xz -C /opt/zig --strip-components=1 \
    && rm /tmp/zig.tar.xz \
    && ln -sf /opt/zig/zig /usr/local/bin/zig \
    && zig version

# The repo is bind-mounted from macOS; vendor/ is a named volume.
RUN git config --global --add safe.directory '*'

WORKDIR /work/unkernel
CMD ["/bin/bash"]
