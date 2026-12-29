# Export the JDK and missing Debian 13 headless browser/audio libraries without host sudo.
FROM eclipse-temurin:17-jdk AS jdk
FROM debian:13-slim AS audio
WORKDIR /packages
RUN --mount=type=secret,id=cloud_ca,required=true,mode=0444 \
    sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && \
    echo 'Acquire::https::CaInfo "/run/secrets/cloud_ca";' > /etc/apt/apt.conf.d/cloud && \
    apt-get update && \
    apt-get download pulseaudio pulseaudio-utils libspeexdsp1 libdbus-glib-1-2 && \
    for pkg in *.deb; do dpkg-deb -x "$pkg" /out || exit 1; done
FROM scratch
COPY --from=jdk /opt/java/openjdk /jdk
COPY --from=audio /out/usr/lib/*-linux-gnu/ /lib/
COPY --from=audio /out/usr/lib/pulse-*/modules/ /modules/
COPY --from=audio /out/usr/bin/pulseaudio /out/usr/bin/pactl /bin/
