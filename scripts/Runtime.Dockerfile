FROM mwader/static-ffmpeg:8.1.2@sha256:33f770f812cbfc3de96c547157fc9faf8bd95a36481753439ffa761045167585 AS media

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS sources
RUN printf '#!/bin/sh\nexit 101\n' >/usr/sbin/policy-rc.d && chmod +x /usr/sbin/policy-rc.d \
    && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    postgresql-17 valkey-server qpdf ghostscript libimage-exiftool-perl
COPY stage-native.sh /tmp/stage-native.sh
RUN /bin/sh /tmp/stage-native.sh

FROM scratch
COPY --from=sources /payload/ /
COPY --from=media /ffmpeg /ffprobe /static/
