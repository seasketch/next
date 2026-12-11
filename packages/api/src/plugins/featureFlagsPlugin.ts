import { makeExtendSchemaPlugin, gql } from "graphile-utils";

/**
 * Simple plugin just adds more explicit types to the feature_flags jsonb column
 */
const FeatureFlagsPlugin = makeExtendSchemaPlugin((build) => {
  return {
    typeDefs: gql`
      type FeatureFlags {
        iNaturalistLayers: Boolean
        """
        When true, project admins see the Data Tables tab in layer editors
        and related map UI. Controlled from SeaSketch developer settings.
        """
        dataTables: Boolean
        """
        When true, project admins get the unified Data Tables v2 configuration
        modal, authoring Preview tab, and v2-default upload flow.
        """
        dataTablesV2Admin: Boolean
      }

      extend type Project {
        featureFlags: FeatureFlags @requires(columns: ["feature_flags"])
      }
    `,
    resolvers: {
      Project: {
        featureFlags: async (project) => project.featureFlags,
      },
    },
  };
});

export default FeatureFlagsPlugin;
