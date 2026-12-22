# Datensicherung: pg_dump für den Server, restic (verschlüsselt) für die Kopie außerhalb.
FROM postgres:16-alpine
RUN apk add --no-cache restic openssh-client-default
COPY sichern.sh /sichern.sh
ENTRYPOINT ["sh", "/sichern.sh"]
CMD ["dienst"]
