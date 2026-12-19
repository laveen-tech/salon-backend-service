-- Apply before releasing clients that send request_id. Server access only.
CREATE TABLE IF NOT EXISTS public.booking_requests (
  user_id bigint NOT NULL REFERENCES public.users(user_id) ON DELETE CASCADE,
  request_id varchar(64) NOT NULL,
  fingerprint text NOT NULL,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, request_id)
);
ALTER TABLE public.booking_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.booking_requests FROM anon, authenticated;
