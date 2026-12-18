
update storage.buckets
set allowed_mime_types = array['application/pdf','text/html']::text[]
where id in ('attestations-busaf','attestations-commerciales-busaf')
  and allowed_mime_types is not null
  and not ('text/html'=any(allowed_mime_types));
