#!/bin/bash
set -eu
expected=d09f61a708f3487afa956ff578e60eae5e7a233c
actual=$(git -c safe.directory=/app -C /app rev-parse HEAD)
printf 'source_commit=%s\n' "$actual"
test "$actual" = "$expected"
gcc --version | head -n 1
g++ --version | head -n 1
cmake --version | head -n 1
dpkg-query -W gcc g++ make
cmake -S /app -B /work/build \
  -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_FLAGS="-march=x86-64 -mtune=generic" \
  -DCMAKE_CXX_FLAGS="-march=x86-64 -mtune=generic" \
  -DCMAKE_C_FLAGS_RELEASE="-O1 -DNDEBUG" -DCMAKE_CXX_FLAGS_RELEASE="-O1 -DNDEBUG" \
  -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_CPU_REPACK=OFF \
  -DGGML_SSE42=OFF -DGGML_AVX=OFF -DGGML_AVX2=OFF -DGGML_AVX_VNNI=OFF \
  -DGGML_BMI2=OFF -DGGML_FMA=OFF -DGGML_F16C=OFF -DGGML_AVX512=OFF \
  -DGGML_AVX512_VBMI=OFF -DGGML_AVX512_VNNI=OFF -DGGML_AVX512_BF16=OFF \
  -DGGML_AMX_TILE=OFF -DGGML_AMX_INT8=OFF -DGGML_AMX_BF16=OFF \
  -DGGML_OPENMP=OFF -DGGML_BLAS=OFF -DGGML_LLAMAFILE=OFF \
  -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON -DWHISPER_BUILD_SERVER=OFF \
  -DWHISPER_CURL=OFF -DWHISPER_COMMON_FFMPEG=OFF
set +e
cmake --build /work/build --target whisper-cli --parallel 1
status=$?
set -e
if [ -r /sys/fs/cgroup/memory.peak ]; then printf 'build_memory_peak_bytes='; cat /sys/fs/cgroup/memory.peak
elif [ -r /sys/fs/cgroup/memory/memory.max_usage_in_bytes ]; then printf 'build_memory_peak_bytes='; cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes
else printf 'build_memory_peak_bytes=unavailable\n'; if [ "$status" -eq 0 ]; then status=3; fi
fi
printf 'build_exit=%s\n' "$status"
exit "$status"
