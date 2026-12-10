--! Previous: sha1:9c6f92030a74979099b40bf2d5a14bc891be6923
--! Hash: sha1:01aeced9d7f855c2290ec9b5b71dbcd90e3b549a
--! Message: Record original Esri JSON uploads

-- Original Esri JSON uploads are stored beside the normalized FlatGeobuf.
-- People often save ArcGIS "JSON" exports with a .geojson extension.
alter type data_upload_output_type add value if not exists 'EsriJSON';
