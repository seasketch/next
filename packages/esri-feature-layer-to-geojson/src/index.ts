import { fetchFeatures, getLayerName } from "./fetchFeatures";
import { FeatureCollectionBuffer } from "./featureCollectionBuffer";
import { Deferred } from "./Deferred";
import { uploadStreamToR2 } from "./r2Upload";

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext
  ): Promise<Response> {
    if (request.method !== "GET") {
      return new Response("Only GET requests are supported", {
        status: 405,
      });
    }
    const params = new URL(request.url).searchParams;
    const location = params.get("location");
    if (!location) {
      return new Response("Missing location parameter", {
        status: 400,
      });
    }
    const includeAttachments = params.get("includeAttachments") === "true";
    const store = params.get("store") === "true";

    // Exclude requests from unauthorized origins
    const referer = request.headers.get("referer");
    if (referer) {
      const ref = new URL(referer);
      if (
        !ref.host.includes("seasketch.org") &&
        !ref.host.includes("localhost")
      ) {
        return new Response("Not authorized", {
          status: 403,
        });
      }
    }

    // Fetch the layer name from service metadata and use it as the filename.
    let layerName = params.get("download");
    if (!layerName) {
      try {
        layerName = await getLayerName(location);
      } catch (e: unknown) {
        return new Response(e instanceof Error ? e.toString() : String(e), {
          status: 500,
        });
      }
    }

    if (store) {
      const safeLayerName = layerName.replace(/[/\\]+/g, "-");
      const key = `${crypto.randomUUID()}/${safeLayerName}.geojson.json`;
      const { readable, writable } = new TransformStream<
        Uint8Array,
        Uint8Array
      >();
      const writer = writable.getWriter();
      const encoder = new TextEncoder();
      let fetchError: unknown = null;

      const uploadPromise = uploadStreamToR2(
        env.SPATIAL_UPLOADS_BUCKET,
        key,
        readable,
        { contentType: "application/json" }
      );

      const producerPromise = (async () => {
        try {
          await writer.write(
            encoder.encode(`{"type":"FeatureCollection","features":[`)
          );
          let hasWrittenFeature = false;
          const pages = fetchFeatures(location, { includeAttachments });
          while (true) {
            let next: IteratorResult<{
              features: unknown[];
              pagesFetched: number;
            }>;
            try {
              next = await pages.next();
            } catch (e) {
              fetchError = e;
              throw e;
            }
            if (next.done) {
              break;
            }
            const page = next.value;
            if (page.features.length > 0) {
              const prefix = hasWrittenFeature ? "," : "";
              const body = JSON.stringify(page.features).slice(1, -1);
              await writer.write(encoder.encode(prefix + body));
              hasWrittenFeature = true;
            }
          }
          await writer.write(encoder.encode(`]}`));
          await writer.close();
        } catch (e) {
          await writer.abort(e).catch(() => {});
          throw e;
        }
      })();

      const [producerResult, uploadResult] = await Promise.allSettled([
        producerPromise,
        uploadPromise,
      ]);

      if (
        producerResult.status === "rejected" ||
        uploadResult.status === "rejected"
      ) {
        const failure =
          fetchError ??
          (uploadResult.status === "rejected"
            ? uploadResult.reason
            : producerResult.status === "rejected"
              ? producerResult.reason
              : new Error("Unknown export failure"));
        const errorMessage =
          failure instanceof Error && failure.message
            ? failure.message
            : "Failed to complete retrieval of features from ArcGIS server.";
        console.error(
          JSON.stringify({
            message: "esri feature layer export to R2 failed",
            location,
            key,
            error: errorMessage,
          })
        );
        return new Response(errorMessage, {
          status: fetchError ? 400 : 500,
        });
      }

      return new Response(JSON.stringify({ key }), {
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
        },
      });
    }

    const headers = {
      "content-type": "application/json",
      // Cache for 3 hours
      "cache-control": "public, max-age=10800",
      "content-disposition": `attachment; filename=${layerName}.geojson`,
    };

    // Setup streams and buffers for handling paged feature data
    const { readable, writable } = new TransformStream<
      Uint8Array,
      Uint8Array
    >();
    const writer = writable.getWriter();
    // The collection will buffer features in memory until the thresholds are
    // met, while also streaming data to the TransformStream.
    const collection = new FeatureCollectionBuffer(
      writer,
      env.STREAMING_RESPONSE_BYTES_THRESHOLD,
      env.STREAMING_RESPONSE_PAGES_THRESHOLD
    );

    // Represent the response as a deferred promise so that the function can
    // return the response only after it is determined whether to return a
    // streaming response or to buffer the entire feature collection in memory
    // first.
    const deferred = new Deferred<Response>();

    // Tells the cloudflare worker environment to keep executing the worker
    // until paging of features is complete. This is necessary because we
    // may return a Response with a streaming body.
    ctx.waitUntil(
      (async () => {
        try {
          for await (const page of fetchFeatures(location, {
            includeAttachments,
          })) {
            // If thresholds are met, immediately return a streaming response
            if (!deferred.isResolved && collection.overStreamingThreshold()) {
              deferred.resolve!(
                new Response(readable, {
                  headers,
                })
              );
            }
            collection.writePage(page);
          }
          // After paging through all features, if a streaming response has not
          // been returned yet, resolve a response with the entire feature
          // collection buffered in memory.
          if (!deferred.isResolved) {
            const body = collection.toJSON();
            const byteLength = collection.encoder.encode(body).byteLength;
            return deferred.resolve!(
              new Response(body, {
                headers: {
                  ...headers,
                  "content-length": byteLength.toString(),
                  "x-seasketch-pages": collection.pagesFetched.toString(),
                },
              })
            );
          } else {
            // If a streaming response has been returned, finish writing the
            // feature collection to the stream and close the writer.
            collection.finish();
            return writer.close();
          }
        } catch (e: unknown) {
          let errorMessage =
            "Failed to complete retrieval of features from ArcGIS server. ";
          if (e instanceof Error && e.message) {
            errorMessage = e.message;
          }
          if (!deferred.isResolved) {
            deferred.resolve!(
              new Response(errorMessage, {
                status: 400,
              })
            );
          } else {
            await writer.abort(e).catch(() => {});
            console.error(
              JSON.stringify({
                message: "esri feature layer streaming response failed",
                location,
                error: errorMessage,
              })
            );
          }
        }
      })()
    );

    // Only return a response after the deferred promise has been resolved.
    // This may be a streaming response, in which case the waitUntil call
    // will keep the worker open until the streaming response is complete.
    // Or, it may be a buffered response, in which case the worker will
    // close after the response is returned.
    const response = await deferred.promise;
    if (response.ok) {
      ctx.waitUntil(caches.default.put(request, response.clone()));
    }
    return response;
  },
} satisfies ExportedHandler<Env>;
