--! Previous: sha1:e3b72137c650ed9b274491130cc8f5493a40ee34
--! Hash: sha1:86b6ad5ce11bbaad79b0e44ba308fbe62d06a49c

-- Enter migration here

-- Auth0 stores the identity provider in the subject prefix, e.g.
-- google-oauth2|… or auth0|… for email/password. Expose only that prefix so
-- project admins can tell look-alike accounts apart without seeing the raw sub.
CREATE OR REPLACE FUNCTION public.users_auth_provider(u public.users) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT CASE
    WHEN session_is_superuser()
      OR EXISTS (
        SELECT 1
        FROM project_participants
        WHERE project_participants.user_id = u.id
          AND session_is_admin(project_participants.project_id)
      )
    THEN NULLIF(split_part(u.sub, '|', 1), '')
    ELSE NULL
  END;
$$;

COMMENT ON FUNCTION public.users_auth_provider(u public.users) IS
  'Auth0 identity-provider prefix for this account, such as google-oauth2 or auth0. Visible to project admins of projects the user has joined.';

REVOKE ALL ON FUNCTION public.users_auth_provider(u public.users) FROM PUBLIC;
GRANT ALL ON FUNCTION public.users_auth_provider(u public.users) TO seasketch_user;
GRANT ALL ON FUNCTION public.users_auth_provider(u public.users) TO seasketch_superuser;
