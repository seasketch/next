-- Original Esri JSON uploads are stored beside the normalized FlatGeobuf.
-- People often save ArcGIS "JSON" exports with a .geojson extension.
alter type data_upload_output_type add value if not exists 'EsriJSON';
