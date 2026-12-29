# Image for the spatial uploads handler. Build context is the repo root (see
# UploadHandlerLambdaStack, scripts/build-images.mjs, and compose.yaml).
#
# The `tools`, `gdal`, and `runtime` stages are the slow part: GDAL and its
# libraries, tippecanoe, go-pmtiles, rclone, unrar, and the Python raster
# libraries on the Lambda Node base. Nothing in them depends on SeaSketch
# code. The "Spatial uploads runtime cache" workflow builds them on Actions
# and exports every layer as a BuildKit registry cache at
#
#   ghcr.io/seasketch/spatial-uploads-runtime:cache
#
# Every builder of this file (compose.yaml, the CDK stack, build-images.mjs)
# passes that as --cache-from, so a machine that has never built GDAL pulls
# the finished layers instead, and a machine whose checkout changes one of
# these stages builds what changed and reuses the rest. Nothing has to be
# published before a branch can be built or deployed; a cache miss is a slow
# build, not a failure.
#
# The base image is pinned by digest. BuildKit keys a stage's cache on the
# base image it resolved, so a floating tag would invalidate every layer the
# day AWS republished it. Bump the digest deliberately, with the libraries.
#
# Heavily inspired by
# https://github.com/lambgeo/docker-lambda/blob/master/dockerfiles/Dockerfile
ARG LAMBDA_NODE_BASE=public.ecr.aws/lambda/nodejs:24@sha256:8466f17dcfbec19afcfefff53964fac7bc3f7975fa132d5fd74dce53004827d0

FROM --platform=linux/amd64 ${LAMBDA_NODE_BASE} AS tools
WORKDIR /usr/app
RUN dnf install -y tar unzip
RUN curl https://rclone.org/install.sh | bash
RUN dnf install -y git clang sqlite-devel zlib-devel make
RUN curl -O -L https://github.com/felt/tippecanoe/archive/refs/tags/2.64.0.tar.gz
RUN mkdir ./tippecanoe
RUN tar -zxvf 2.64.0.tar.gz -C ./tippecanoe --strip-components=1
WORKDIR /usr/app/tippecanoe
RUN make -j
RUN make install
WORKDIR /usr/app
RUN curl -L https://github.com/protomaps/go-pmtiles/releases/download/v1.8.0/go-pmtiles_1.8.0_Linux_x86_64.tar.gz > ./pmtiles.tar.gz
RUN tar -zxvf ./pmtiles.tar.gz

FROM --platform=linux/amd64 ${LAMBDA_NODE_BASE} AS gdal
RUN dnf update -y
RUN dnf install -y git autoconf libtool flex bison cmake make \
      tar gzip gcc gcc-c++ libpng-devel nasm \
      libxml2-devel readline-devel openssl-devel curl-devel \
      cmake3 && dnf clean all

ENV PREFIX=/usr
# pkg-config
ENV PKGCONFIG_VERSION=0.29.2
RUN mkdir /tmp/pkg-config \
  && curl -sfL https://pkg-config.freedesktop.org/releases/pkg-config-${PKGCONFIG_VERSION}.tar.gz | tar zxf - -C /tmp/pkg-config --strip-components=1 \
  && cd /tmp/pkg-config \
  && CFLAGS="-O2 -Wl,-S" ./configure --prefix=$PREFIX --with-internal-glib \
  && make -j $(nproc) --silent && make install && make clean \
  && rm -rf /tmp/pkg-config

ENV PKG_CONFIG_PATH=$PREFIX/lib/pkgconfig/

RUN dnf install -y sqlite sqlite-devel

RUN dnf install -y expat expat-devel

ENV \
  SQLITE3_LIBS="-L/usr/lib64 -lsqlite3" \
  SQLITE3_INCLUDE_DIR="/usr/include" \
  SQLITE3_CFLAGS="$CFLAGS -I/usr/include" \
  PATH=/usr/bin/:$PATH

RUN dnf install -y libxml2 libxml2-devel

RUN dnf install -y nghttp2 libnghttp2 libnghttp2-devel

RUN dnf install -y libcurl-minimal libcurl-devel

RUN mkdir /tmp/libdeflate \
  && curl -sfL https://github.com/ebiggers/libdeflate/archive/v1.10.tar.gz | tar zxf - -C /tmp/libdeflate --strip-components=1 \
  && cd /tmp/libdeflate \
  && make -j $(nproc) --silent PREFIX=$PREFIX && make install \
  && rm -rf /tmp/libdeflate

RUN dnf install -y libpng libpng-devel

RUN dnf install -y libjpeg-turbo libjpeg-turbo-devel
RUN dnf install -y libwebp libwebp-devel
RUN dnf install -y libzstd libzstd-devel

ENV LERC_VERSION=2.2.1
RUN mkdir /tmp/lerc \
  && curl -sfL https://github.com/Esri/lerc/archive/v${LERC_VERSION}.tar.gz | tar zxf - -C /tmp/lerc --strip-components=1 \
  && cd /tmp/lerc \
  && cmake3 . \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX:PATH=$PREFIX \
    -DCMAKE_INSTALL_LIBDIR:PATH=lib \
    -DCMAKE_C_FLAGS="-O2 -Wl,-S" \
    -DCMAKE_CXX_FLAGS="-O2 -Wl,-S" \
  && make -j $(nproc) --silent && make install \
  && rm -rf /tmp/lerc

RUN dnf install -y libtiff libtiff-devel
RUN dnf install -y openjpeg2 openjpeg2-devel

ENV GEOS_VERSION=3.12.1
RUN mkdir /tmp/geos \
  && curl -sfL https://github.com/libgeos/geos/archive/refs/tags/${GEOS_VERSION}.tar.gz | tar zxf - -C /tmp/geos --strip-components=1 \
  && cd /tmp/geos \
  && mkdir build && cd build \
  && cmake3 .. \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX:PATH=$PREFIX \
    -DCMAKE_INSTALL_LIBDIR:PATH=lib \
    -DCMAKE_C_FLAGS="-O2 -Wl,-S" \
    -DCMAKE_CXX_FLAGS="-O2 -Wl,-S" \
  && make -j $(nproc) --silent && make install \
  && rm -rf /tmp/geos

ENV PROJ_VERSION=9.3.1
RUN mkdir /tmp/proj && mkdir /tmp/proj/data \
  && curl -sfL https://github.com/OSGeo/proj/archive/${PROJ_VERSION}.tar.gz | tar zxf - -C /tmp/proj --strip-components=1 \
  && cd /tmp/proj \
  && mkdir build && cd build \
  && cmake3 .. \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX:PATH=$PREFIX \
    -DCMAKE_INSTALL_LIBDIR:PATH=lib \
    -DCMAKE_INSTALL_INCLUDEDIR:PATH=include \
    -DBUILD_TESTING=OFF \
    -DCMAKE_C_FLAGS="-O2 -Wl,-S" \
    -DCMAKE_CXX_FLAGS="-O2 -Wl,-S" \
  && make -j $(nproc) --silent && make install \
  && rm -rf /tmp/proj

# GeoTIFF
ENV LIBGEOTIFF_VERSION=1.7.1
RUN mkdir /tmp/libgeotiff \
  && curl -sfL https://github.com/OSGeo/libgeotiff/releases/download/${LIBGEOTIFF_VERSION}/libgeotiff-${LIBGEOTIFF_VERSION}.tar.gz | tar zxf - -C /tmp/libgeotiff --strip-components=1 \
  && cd /tmp/libgeotiff \
  && LDFLAGS="-Wl,-rpath,'\$\$ORIGIN'" CFLAGS="-O2 -Wl,-S" CXXFLAGS="-O2 -Wl,-S" ./configure \
    --prefix=$PREFIX \
    --with-proj=$PREFIX \
    --with-jpeg=$PREFIX \
    --with-zip=yes \
    --with-zlib \
    --with-libtiff=$PREFIX \
  && make -j $(nproc) --silent && make install \
  && rm -rf /tmp/libgeotiff

# Build blosc (needed for ZARR)
ENV BLOSC_VERSION=1.21.0
RUN mkdir /tmp/blosc \
  && curl -sfL https://github.com/Blosc/c-blosc/archive/refs/tags/v${BLOSC_VERSION}.tar.gz | tar zxf - -C /tmp/blosc --strip-components=1 \
  && cd /tmp/blosc \
  && cmake3 -G"Unix Makefiles" \
    -DCMAKE_INSTALL_PREFIX:PATH=$PREFIX \
    -DCMAKE_INSTALL_LIBDIR:PATH=lib \
    -DCMAKE_INSTALL_RPATH="$ORIGIN" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_C_FLAGS="-O2 -Wl,-S" \
    -DCMAKE_CXX_FLAGS="-O2 -Wl,-S" \
    -DBUILD_SHARED=ON \
    -DBUILD_STATIC=OFF \
    -DBUILD_BENCHMARKS=OFF \
    -DBUILD_FUZZERS=OFF \
    -DBUILD_TESTS=OFF \
    -DPREFER_EXTERNAL_LZ4=ON \
    -DPREFER_EXTERNAL_ZLIB=ON \
    -DPREFER_EXTERNAL_ZSTD=ON \
    -DDEACTIVATE_SNAPPY=OFF . \
  && make -j $(nproc) --silent && make install && make clean \
  && rm -rf /tmp/blosc

# libcrypto (for GPC access)
RUN mkdir /tmp/cryptopp \
  && curl -sfL https://github.com/weidai11/cryptopp/archive/refs/tags/CRYPTOPP_8_6_0.tar.gz | tar zxf - -C /tmp/cryptopp --strip-components=1 \
  && cd /tmp/cryptopp \
  && make -j $(nproc) --silent && make install PREFIX=$PREFIX \
  && rm -rf /tmp/cryptopp

# szip (for hdf)
ENV SZIP_VERSION=2.1.1
RUN mkdir /tmp/szip \
  && curl -sfL https://support.hdfgroup.org/ftp/lib-external/szip/${SZIP_VERSION}/src/szip-${SZIP_VERSION}.tar.gz | tar zxf - -C /tmp/szip --strip-components=1 \
  && cd /tmp/szip \
  && CFLAGS="-O2 -Wl,-S" CXXFLAGS="-O2 -Wl,-S" ./configure --prefix=$PREFIX --disable-static \
  && make -j $(nproc) --silent && make install && make clean \
  && rm -rf /tmp/szip

RUN dnf install -y libtirpc libtirpc-devel

# Install HDF5 from source
ENV HDF5_VERSION=1.10.5
RUN mkdir /tmp/hdf5 \
    && curl -sfL https://support.hdfgroup.org/ftp/HDF5/current/src/hdf5-${HDF5_VERSION}.tar.gz | tar zxf - -C /tmp/hdf5 --strip-components=1 \
    && cd /tmp/hdf5 \
    && ./configure --prefix=$PREFIX --enable-shared \
    && make -j $(nproc) && make install \
    && rm -rf /tmp/hdf5

# Install NetCDF from source
ENV NETCDF_VERSION=4.8.1
RUN mkdir /tmp/netcdf \
    && curl -sfL https://github.com/Unidata/netcdf-c/archive/refs/tags/v${NETCDF_VERSION}.tar.gz | tar zxf - -C /tmp/netcdf --strip-components=1 \
    && cd /tmp/netcdf \
    && ./configure --prefix=$PREFIX --enable-shared --disable-dap \
    && make -j $(nproc) && make install \
    && rm -rf /tmp/netcdf

# Install for python bindings (gdal_calc)
RUN dnf install -y openssl python-pip python3 swig python-devel
RUN LD_LIBRARY_PATH="" pip install cython numpy==1.25 wheel --no-binary numpy

# Apache Arrow C++ and Parquet. The GeoParquet driver, including the Parquet
# GEOMETRY logical type (libarrow >= 21, GDAL >= 3.12), is not part of the
# gdal-async prebuild. ogr2ogr in this image is what opens uploaded parquet.
# The Lambda base is microdnf, which cannot run the Arrow release RPM's
# config-manager scriptlet or parse its signing key, so the repo is written
# directly and packages are pinned.
RUN printf '%s\n' \
      '[apache-arrow]' \
      'name=Apache Arrow' \
      'baseurl=https://packages.apache.org/artifactory/arrow/amazon-linux/2023/$basearch/' \
      'gpgcheck=0' \
      'enabled=1' \
      > /etc/yum.repos.d/apache-arrow.repo \
  && dnf install -y arrow-devel-26.0.1 parquet-devel-26.0.1 \
  && python3 -c 'import subprocess; v=subprocess.check_output(["rpm","-q","--qf","%{VERSION}","arrow-devel"], text=True).strip(); print("arrow", v); major=int(v.split(".")[0]); assert major>=21, "libarrow %s cannot read the Parquet GEOMETRY logical type" % v'

# GDAL. Keep this on the same 3.12 line as the gdal-async package: the Node
# bindings open the FlatGeobuf this stage's ogr2ogr writes. Arrow 26 headers
# require C++20, so the build sets CMAKE_CXX_STANDARD=20.
ENV GDAL_VERSION=3.12.3
RUN mkdir /tmp/gdal \
  && curl -sfL https://github.com/OSGeo/gdal/archive/refs/tags/v${GDAL_VERSION}.tar.gz | tar zxf - -C /tmp/gdal --strip-components=1 \
  && cd /tmp/gdal \
  && mkdir build && cd build \
  && cmake3 .. \
    -DGDAL_USE_EXTERNAL_LIBS=ON \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX:PATH=$PREFIX \
    -DCMAKE_INSTALL_LIBDIR:PATH=lib64 \
    -DCMAKE_C_FLAGS="-O2 -Wl,-S" \
    -DCMAKE_CXX_FLAGS="-O2 -Wl,-S" \
    -DGDAL_SET_INSTALL_RELATIVE_RPATH=ON \
    -DGDAL_USE_TIFF_INTERNAL=OFF \
    -DGDAL_USE_GEOTIFF_INTERNAL=OFF \
    -DGDAL_USE_LERC_INTERNAL=OFF \
    -DGDAL_USE_NETCDF=ON \
    -DGDAL_USE_PARQUET=ON \
    -DGDAL_USE_ARROW=ON \
    -DCMAKE_CXX_STANDARD=20 \
    -DCMAKE_CXX_STANDARD_REQUIRED=ON \
    -DLERC_INCLUDE_DIR=$PREFIX/include \
    -DLERC_LIBRARY=$PREFIX/lib/libLercLib.so \
    -DPNG_PNG_INCLUDE_DIR=$PREFIX/include \
    -DPNG_LIBRARY_RELEASE=$PREFIX/lib64/libpng.so \
    -DBUILD_PYTHON_BINDINGS=ON \
  && make -j $(nproc) --silent && make install \
  && ogrinfo --version \
  && ogrinfo --formats | grep -i parquet \
  && rm -rf /tmp/gdal

# unar
RUN curl -O https://www.rarlab.com/rar/unrarsrc-6.0.7.tar.gz && \
  tar -xzf unrarsrc-6.0.7.tar.gz && \
  cd unrar && \
  make -f makefile && \
  cp unrar /usr/local/bin/

# The Lambda base with the native tools installed. This is the last stage
# the registry cache covers; the workflow builds `--target runtime`.
FROM --platform=linux/amd64 ${LAMBDA_NODE_BASE} AS runtime
WORKDIR ${LAMBDA_TASK_ROOT}
# Bring C libs from lambgeo/lambda-gdal image
COPY --from=gdal /usr/lib/ /usr/lib/
COPY --from=gdal /usr/lib64/ /usr/lib64/
COPY --from=gdal /usr/include/ /usr/include/
COPY --from=gdal /usr/share/ /usr/share/
COPY --from=gdal /usr/bin/ /usr/bin/

ENV \
  GDAL_DATA=/usr/share/gdal \
  PROJ_LIB=/usr/share/proj \
  GDAL_CONFIG=/usr/bin/gdal-config \
  GEOS_CONFIG=/usr/bin/geos-config \
  PATH=/usr/bin:$PATH

COPY --from=tools /usr/local/bin/tippecanoe /usr/local/bin/tippecanoe
COPY --from=tools /usr/bin/rclone /bin/rclone
COPY --from=tools /usr/bin/unzip /bin/unzip
COPY --from=tools /usr/app/pmtiles /bin/pmtiles
COPY --from=gdal /usr/local/bin/unrar /usr/bin/unrar
# LD_LIBRARY_PATH flag is necessary to avoid ssl errors
RUN dnf install -y openssl python-pip python3 swig python-devel
RUN LD_LIBRARY_PATH="" pip install cython numpy==1.25
RUN LD_LIBRARY_PATH="" pip3 install --no-cache-dir --upgrade rasterio fiona

# The application, compiled on the plain Lambda base. Cheap, and rebuilt on
# every source change.
FROM --platform=linux/amd64 ${LAMBDA_NODE_BASE} AS builder
WORKDIR /usr/app
# Only these workspaces are copied. npm ci refuses a lockfile whose other
# workspaces are absent, and npm ci --workspace still installs every
# workspace. npm install keeps the locked versions for the packages present.
# devDependencies stay: gdal-async and aws-sdk are imported by the handler
# at runtime and their types are needed to compile.
#
# Manifests first so the install layer survives source edits.
COPY package.json package-lock.json ./
COPY packages/spatial-uploads-handler/package.json ./packages/spatial-uploads-handler/
COPY packages/geostats-types/package.json ./packages/geostats-types/
COPY packages/metadata-parser/package.json ./packages/metadata-parser/
COPY packages/ai-data-analyst/package.json ./packages/ai-data-analyst/
RUN npm install --no-audit --no-fund
COPY packages/geostats-types ./packages/geostats-types
COPY packages/metadata-parser ./packages/metadata-parser
COPY packages/ai-data-analyst ./packages/ai-data-analyst
# Copy spatial-uploads-handler source and config explicitly rather than the
# whole directory: .dockerignore exempts packages/spatial-uploads-handler/dist
# for Compose Watch, so copying the directory would pull host dist/ into the
# context and bust this build layer whenever spatial-uploads-tsc emits.
COPY packages/spatial-uploads-handler/tsconfig.json \
     packages/spatial-uploads-handler/handler.ts \
     packages/spatial-uploads-handler/*.d.ts \
     ./packages/spatial-uploads-handler/
COPY packages/spatial-uploads-handler/src ./packages/spatial-uploads-handler/src
COPY packages/spatial-uploads-handler/bin ./packages/spatial-uploads-handler/bin
RUN npm run build --workspace=spatial-uploads-handler

FROM runtime
WORKDIR ${LAMBDA_TASK_ROOT}
# Keep the workspace layout: node_modules/@seasketch/* and ai-data-analyst
# are symlinks into packages/, and any package-local node_modules must stay
# next to the code that resolves them.
COPY --from=builder /usr/app/node_modules ./node_modules
COPY --from=builder /usr/app/packages ./packages
COPY packages/spatial-uploads-handler/.rclone.conf /var/task/rclone.conf
CMD ["packages/spatial-uploads-handler/dist/handler.processUpload"]
