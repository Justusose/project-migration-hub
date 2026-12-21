# Selliboo database schema

Generated from `supabase/migrations/` by `bun scripts/generate-db-artifacts.ts`. Do not edit by hand.

Schema version: 7

## Tables

### admin_audit_log

- `action` text
- `admin_email` text
- `admin_id` uuid
- `after_state` jsonb
- `before_state` jsonb
- `created_at` timestamp with time zone
- `details` text
- `id` uuid
- `impersonated_user_id` text
- `ip_address` text
- `severity` text
- `target_id` text
- `target_type` text

Policies: `Admins read audit`, `Admins write audit`

### conversations

- `channel` text
- `created_at` timestamp with time zone
- `customer_name` text
- `id` uuid
- `mode` text
- `updated_at` timestamp with time zone
- `user_id` uuid

Policies: `Owner insert`, `Owner or admin delete`, `Owner or admin read`, `Owner or admin update`

### credit_ledger

- `actor_email` text
- `actor_id` text
- `balance_after` integer
- `created_at` timestamp with time zone
- `delta` integer
- `id` text
- `kind` text
- `reason` text
- `user_id` text
- `version` bigint

Policies: `credit_ledger_owner_read`

### customers

- `channel` text
- `created_at` timestamp with time zone
- `id` uuid
- `name` text
- `notes` text
- `phone` text
- `tags` ARRAY
- `updated_at` timestamp with time zone
- `user_id` uuid

Policies: `Owner insert`, `Owner or admin delete`, `Owner or admin read`, `Owner or admin update`

### document_link_revocations

- `created_at` timestamp with time zone
- `document_key` text
- `document_type` text
- `id` uuid
- `link_id` text
- `reason` text
- `revoked_before` timestamp with time zone
- `revoked_by` uuid
- `user_id` uuid

Policies: `Merchants read own document revocations`

### follow_ups

- `created_at` timestamp with time zone
- `customer_name` text
- `id` uuid
- `kind` text
- `message` text
- `scheduled_for` timestamp with time zone
- `status` text
- `updated_at` timestamp with time zone
- `user_id` uuid

Policies: `Owner insert`, `Owner or admin delete`, `Owner or admin read`, `Owner or admin update`

### impersonation_sessions

- `admin_email` text
- `admin_id` text
- `created_at` timestamp with time zone
- `expires_at` timestamp with time zone
- `id` text
- `purpose` text
- `reason` text
- `revoked_at` timestamp with time zone
- `scope` text
- `target_business_name` text
- `target_email` text
- `target_user_id` text
- `ticket_ref` text
- `token_hash` text
- `updated_at` timestamp with time zone
- `version` bigint

Policies: `impersonation_sessions_deny_client`

### inventory_movements

- `created_at` timestamp with time zone
- `id` uuid
- `kind` text
- `order_id` text
- `product_id` text
- `quantity` integer
- `reservation_id` uuid
- `user_id` uuid
- `variant_id` text

Policies: `inventory_movements_owner`

### inventory_reservations

- `created_at` timestamp with time zone
- `expires_at` timestamp with time zone
- `id` uuid
- `order_id` text
- `product_id` text
- `quantity` integer
- `status` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `variant_id` text

Policies: `inventory_reservations_owner`

### merchant_appeals

- `appeal_message` text
- `created_at` timestamp with time zone
- `id` text
- `merchant_email` text
- `merchant_name` text
- `resolution_notes` text
- `resolved_at` timestamp with time zone
- `resolved_by` text
- `resolved_by_email` text
- `status` text
- `suspension_reason` text
- `updated_at` timestamp with time zone
- `user_id` text
- `version` bigint

Policies: `merchant_appeals_admin_update`, `merchant_appeals_owner_insert`, `merchant_appeals_owner_read`

### merchant_mfa_recovery_codes

- `batch_id` uuid
- `code_hash` text
- `created_at` timestamp with time zone
- `id` uuid
- `updated_at` timestamp with time zone
- `used_at` timestamp with time zone
- `used_ip` text
- `user_id` uuid
- `version` bigint

Policies: `merchant_mfa_recovery_codes_owner_aal2`

### merchant_order_counters

- `last_number` integer
- `updated_at` timestamp with time zone
- `user_id` uuid

### merchant_payout_account_history

- `action` text
- `actor_user_id` uuid
- `created_at` timestamp with time zone
- `id` uuid
- `new_subaccount_code` text
- `payout_account_id` uuid
- `previous_details` jsonb
- `previous_subaccount_code` text
- `step_up_method` text
- `step_up_verified_at` timestamp with time zone
- `user_id` uuid
- `verified_details` jsonb
- `version` bigint

Policies: `merchant_payout_account_history_owner_read`

### merchant_payout_accounts

- `account_name` text
- `account_number_masked` text
- `bank_code` text
- `bank_name` text
- `business_name` text
- `created_at` timestamp with time zone
- `currency` text
- `id` uuid
- `last_remote_check_at` timestamp with time zone
- `provider` text
- `remote_evidence` jsonb
- `status` text
- `step_up_verified_at` timestamp with time zone
- `subaccount_code` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `verified_at` timestamp with time zone
- `version` bigint

Policies: `merchant_payout_accounts_owner_read`

### merchant_rate_limits

- `active` boolean
- `created_at` timestamp with time zone
- `created_by` uuid
- `id` uuid
- `max_requests` integer
- `note` text
- `period` text
- `policy` text
- `updated_at` timestamp with time zone
- `user_id` uuid

Policies: `Service role manages merchant rate limits`

### merchant_security_notifications

- `body` text
- `created_at` timestamp with time zone
- `id` uuid
- `kind` text
- `metadata` jsonb
- `read_at` timestamp with time zone
- `title` text
- `user_id` uuid
- `version` bigint

Policies: `merchant_security_notifications_owner_mark_read`, `merchant_security_notifications_owner_read`

### messages

- `body` text
- `conversation_id` uuid
- `created_at` timestamp with time zone
- `id` uuid
- `sender` text
- `user_id` uuid

Policies: `Owner insert`, `Owner or admin delete`, `Owner or admin read`, `Owner or admin update`

### meta_ad_accounts

- `access_tier` text
- `account_status` integer
- `ad_account_id` text
- `amount_spent_minor` bigint
- `balance_minor` bigint
- `business_id` text
- `business_name` text
- `currency` text
- `disable_reason` integer
- `funding_source_display` text
- `funding_source_type` integer
- `has_payment_method` boolean
- `id` text
- `is_prepay_account` boolean
- `last_synced_at` timestamp with time zone
- `min_daily_budget_minor` bigint
- `name` text
- `selected` boolean
- `spend_cap_minor` bigint
- `timezone_name` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_ad_accounts_owner`

### meta_ad_actions

- `action` text
- `actor_email` text
- `actor_id` text
- `ad_account_id` text
- `after_state` jsonb
- `before_state` jsonb
- `confirmed_spend_modal` boolean
- `created_at` timestamp with time zone
- `entity_id` text
- `entity_type` text
- `id` text
- `user_id` uuid
- `version` bigint

Policies: `meta_ad_actions_owner_read`

### meta_ad_campaigns

- `ad_account_id` text
- `clicks` bigint
- `created_at` timestamp with time zone
- `currency` text
- `daily_budget_minor` bigint
- `id` text
- `impressions` bigint
- `meta_campaign_id` text
- `name` text
- `objective` text
- `page_id` text
- `special_ad_categories` jsonb
- `spend_minor` bigint
- `status` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_ad_campaigns_owner_read`, `meta_ad_campaigns_owner_write`

### meta_ad_sets

- `ad_account_id` text
- `billing_event` text
- `campaign_id` text
- `created_at` timestamp with time zone
- `daily_budget_minor` bigint
- `id` text
- `meta_ad_set_id` text
- `name` text
- `optimization_goal` text
- `status` text
- `targeting_summary` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_ad_sets_owner_read`, `meta_ad_sets_owner_write`

### meta_ads

- `ad_account_id` text
- `ad_set_id` text
- `campaign_id` text
- `created_at` timestamp with time zone
- `destination_url` text
- `headline` text
- `id` text
- `instagram_actor_id` text
- `media_url` text
- `meta_ad_id` text
- `name` text
- `page_id` text
- `partnership_content_id` text
- `primary_text` text
- `status` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_ads_owner_read`, `meta_ads_owner_write`

### meta_approval_registry

- `build_sha` text
- `capability_code` text
- `capability_index` integer
- `code_review_status` text
- `evidence_ready` boolean
- `external_meta_status` text
- `negative_test_passed` boolean
- `positive_test_passed` boolean
- `reviewer_notes` text
- `sanitized_test_asset_alias` text
- `server_gate_verified` boolean
- `ui_verified` boolean
- `updated_at` timestamp with time zone
- `version` bigint

Policies: `meta_approval_registry_admin`

### meta_asset_registry

- `api_version` text
- `asset_id` text
- `asset_type` text
- `coexistence_mode` boolean
- `currency` text
- `declined_scopes` jsonb
- `granted_scopes` jsonb
- `handle` text
- `id` text
- `last_checked_at` timestamp with time zone
- `last_error_code` text
- `last_error_message` text
- `linked_page_id` text
- `name` text
- `parent_business_id` text
- `provider` text
- `quality_rating` text
- `selected` boolean
- `state` text
- `tasks` jsonb
- `timezone_name` text
- `token_expires_at` timestamp with time zone
- `updated_at` timestamp with time zone
- `user_id` uuid
- `verified_name` text
- `version` bigint

Policies: `meta_asset_registry_owner`

### meta_consent_records

- `channel` text
- `contact_key` text
- `granted` boolean
- `id` text
- `opted_out_at` timestamp with time zone
- `purpose` text
- `source` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_consent_records_owner`

### meta_contact_identities

- `asset_id` text
- `avatar_url` text
- `cached_at` timestamp with time zone
- `display_name` text
- `expires_at` timestamp with time zone
- `id` text
- `profile_access_available` boolean
- `provider` text
- `scoped_user_id` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `username` text
- `version` bigint

Policies: `meta_contact_identities_owner`

### meta_conversion_configs

- `dataset_id` text
- `enabled` boolean
- `id` text
- `instagram_account_id` text
- `lawful_consent_basis_confirmed` boolean
- `mappings` jsonb
- `page_id` text
- `test_event_code` text
- `test_mode` boolean
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_conversion_configs_owner`

### meta_conversion_outbox

- `attempts` integer
- `created_at` timestamp with time zone
- `currency` text
- `dataset_id` text
- `event_id` text
- `event_name` text
- `fbtrace_id` text
- `id` text
- `last_error` text
- `order_id` text
- `order_number` integer
- `page_id` text
- `psid_or_igsid_masked` text
- `status` text
- `test_mode` boolean
- `updated_at` timestamp with time zone
- `user_id` uuid
- `value_ngn` integer
- `version` bigint

Policies: `meta_conversion_outbox_owner`

### meta_deletion_requests

- `completed_at` timestamp with time zone
- `confirmation_code` text
- `created_at` timestamp with time zone
- `id` text
- `meta_user_id` text
- `purged_domains` jsonb
- `source` text
- `status` text
- `user_id` text
- `version` bigint

Policies: `meta_deletion_requests_admin`

### meta_discovery_sessions

- `assets` jsonb
- `businesses` jsonb
- `channel` text
- `created_at` timestamp with time zone
- `encrypted_asset_tokens` jsonb
- `expires_at` timestamp with time zone
- `id` text
- `meta_user_id` text
- `payload` jsonb
- `status` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_discovery_sessions_deny_client`

### meta_grants

- `asset_id` text
- `declined_scopes` jsonb
- `feature_approvals` jsonb
- `granted_scopes` jsonb
- `id` text
- `missing_tasks` jsonb
- `provider` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_grants_owner`

### meta_human_agent_replies

- `agent_label` text
- `agent_user_id` text
- `asset_id` text
- `conversation_id` text
- `created_at` timestamp with time zone
- `delivery_status` text
- `id` text
- `message_preview` text
- `provider` text
- `remote_message_id` text
- `support_reason` text
- `user_id` uuid
- `version` bigint

Policies: `meta_human_agent_replies_owner`

### meta_insight_snapshots

- `asset_id` text
- `fetched_at` timestamp with time zone
- `id` text
- `metric_key` text
- `payload` jsonb
- `platform` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_insight_snapshots_owner`

### meta_lead_forms

- `created_at` timestamp with time zone
- `field_mappings` jsonb
- `form_id` text
- `form_name` text
- `id` text
- `last_synced_at` timestamp with time zone
- `leads_count` integer
- `page_id` text
- `page_name` text
- `retention_notice_confirmed` boolean
- `status` text
- `subscribed` boolean
- `sync_cursor` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_lead_forms_owner`

### meta_linked_identity

- `avatar_url` text
- `display_name` text
- `email` text
- `email_declined` boolean
- `id` text
- `linked_at` timestamp with time zone
- `meta_user_id` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_linked_identity_owner`

### meta_notification_rules

- `enabled` boolean
- `id` text
- `provider` text
- `require_explicit_consent` boolean
- `template_name` text
- `trigger` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_notification_rules_owner`

### meta_page_mentions

- `author_id` text
- `author_name` text
- `created_at` timestamp with time zone
- `id` text
- `mention_post_id` text
- `message` text
- `page_id` text
- `page_name` text
- `permalink_url` text
- `replied` boolean
- `reply_message` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_page_mentions_owner`

### meta_paid_leads

- `ad_id` text
- `ad_name` text
- `answers` jsonb
- `campaign_id` text
- `campaign_name` text
- `contact_preview` jsonb
- `created_at` timestamp with time zone
- `customer_id` text
- `encrypted_contact_payload` text
- `form_id` text
- `form_name` text
- `full_name` text
- `id` text
- `leadgen_id` text
- `marketing_consent_granted` boolean
- `order_number` integer
- `page_id` text
- `source` text
- `status` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_paid_leads_owner`

### meta_partnership_grants

- `allowlist_status` text
- `brand_page_id` text
- `brand_page_name` text
- `caption_preview` text
- `content_id` text
- `creator_handle` text
- `creator_id` text
- `grant_status` text
- `id` text
- `permalink_url` text
- `requested_at` timestamp with time zone
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_partnership_grants_owner`

### meta_rate_limit_snapshots

- `ad_account_util_pct` numeric
- `call_count_pct` numeric
- `id` text
- `total_cpu_time_pct` numeric
- `total_time_pct` numeric
- `updated_at` timestamp with time zone
- `version` bigint

Policies: `meta_rate_limit_snapshots_admin`

### meta_scheduled_posts

- `attempt_count` integer
- `caption` text
- `channel_results` jsonb
- `created_at` timestamp with time zone
- `id` text
- `idempotency_key` text
- `last_error` text
- `media_type` text
- `media_urls` jsonb
- `mention_page_ids` jsonb
- `post_id` text
- `scheduled_for` timestamp with time zone
- `status` text
- `targets` jsonb
- `timezone` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_scheduled_posts_owner`

### meta_subscription_state

- `asset_id` text
- `asset_type` text
- `healthy` boolean
- `id` text
- `last_error` text
- `last_webhook_at` timestamp with time zone
- `payload` jsonb
- `subscribed_fields` jsonb
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_subscription_state_owner`

### meta_token_vault

- `asset_id` text
- `encrypted_token` text
- `id` text
- `provider` text
- `token_expires_at` timestamp with time zone
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_token_vault_deny_client`

### meta_utility_templates

- `body_text` text
- `button_label` text
- `button_url_pattern` text
- `category` text
- `created_at` timestamp with time zone
- `example_values` jsonb
- `id` text
- `language` text
- `meta_template_id` text
- `name` text
- `page_id` text
- `rejection_reason` text
- `source` text
- `status` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_utility_templates_owner`

### meta_webhook_alerts

- `asset_id` text
- `asset_type` text
- `code` text
- `created_at` timestamp with time zone
- `id` text
- `message` text
- `payload` jsonb
- `severity` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `meta_webhook_alerts_owner`

### oauth_sessions

- `channel` text
- `consumed_at` timestamp with time zone
- `created_at` timestamp with time zone
- `encrypted_pkce_verifier` text
- `expires_at` timestamp with time zone
- `nonce` text
- `state_digest` text
- `updated_at` timestamp with time zone
- `user_id` uuid

Policies: `No direct client access to OAuth sessions`

### ops_alerts

- `acknowledged_at` timestamp with time zone
- `acknowledged_by` uuid
- `area` text
- `check_key` text
- `created_at` timestamp with time zone
- `detail` text
- `first_seen_at` timestamp with time zone
- `id` uuid
- `last_notified_at` timestamp with time zone
- `last_seen_at` timestamp with time zone
- `notify_count` integer
- `notify_last_result` text
- `resolved_at` timestamp with time zone
- `severity` text
- `status` text
- `title` text
- `updated_at` timestamp with time zone

Policies: `Service role manages ops alerts`

### orders

- `channel` text
- `created_at` timestamp with time zone
- `customer_id` uuid
- `customer_name` text
- `id` uuid
- `items` text
- `order_number` integer
- `status` text
- `total` integer
- `updated_at` timestamp with time zone
- `user_id` uuid

Policies: `Owner insert`, `Owner or admin delete`, `Owner or admin read`, `Owner or admin update`

### payment_refunds

- `amount` integer
- `created_at` timestamp with time zone
- `failure_reason` text
- `id` uuid
- `idempotency_key` text
- `payment_key` text
- `provider_refund_id` text
- `reason` text
- `status` text
- `transaction_reference` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `payment_refunds_owner_read`

### platform_broadcast_dismissals

- `broadcast_id` text
- `dismissed_at` timestamp with time zone
- `user_id` text
- `version` bigint

Policies: `platform_broadcast_dismissals_owner`

### platform_broadcasts

- `active` boolean
- `body` text
- `created_at` timestamp with time zone
- `created_by` text
- `created_by_email` text
- `dismissed_by` jsonb
- `dismissible` boolean
- `expires_at` timestamp with time zone
- `id` text
- `severity` text
- `target_plan` text
- `target_status` text
- `target_user_id` text
- `title` text
- `updated_at` timestamp with time zone
- `version` bigint

Policies: `platform_broadcasts_admin_write`, `platform_broadcasts_read`

### platform_fee_overrides

- `fee_percent` numeric
- `updated_at` timestamp with time zone
- `updated_by` text
- `user_id` uuid
- `version` bigint

Policies: `platform_fee_overrides_admin_read`, `platform_fee_overrides_admin_write_aal2`

### platform_plans

- `ad_days` integer
- `audience` text
- `channels_summary` text
- `features` jsonb
- `highlight` boolean
- `id` text
- `monthly_credits` integer
- `name` text
- `price` integer
- `promos` jsonb
- `seats` text
- `tagline` text
- `topup_packs` jsonb
- `updated_at` timestamp with time zone
- `updated_by` text
- `version` bigint

Policies: `platform_plans_admin_write`, `platform_plans_read`

### platform_settings

- `custom_fee_overrides` jsonb
- `default_platform_fee_percent` numeric
- `disable_new_signups` boolean
- `id` text
- `maintenance_message` text
- `maintenance_mode` boolean
- `max_platform_fee_ngn` integer
- `meta_webhooks_enabled` boolean
- `min_platform_fee_ngn` integer
- `pause_ai_auto_replies` boolean
- `pause_paystack_checkouts` boolean
- `pause_social_publishing` boolean
- `tiktok_webhooks_enabled` boolean
- `updated_at` timestamp with time zone
- `updated_by` text
- `version` bigint
- `whatsapp_webhooks_enabled` boolean

Policies: `platform_settings_admin_read`, `platform_settings_admin_write_aal2`

### platform_staff

- `created_at` timestamp with time zone
- `email` text
- `emergency_expires_at` timestamp with time zone
- `granted_by` uuid
- `reason` text
- `revoked_at` timestamp with time zone
- `role` text
- `status` text
- `suspended_at` timestamp with time zone
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `Staff read own staff row`

### platform_staff_invites

- `accepted_at` timestamp with time zone
- `accepted_by` uuid
- `created_at` timestamp with time zone
- `email` text
- `expires_at` timestamp with time zone
- `id` uuid
- `invited_by` uuid
- `reason` text
- `revoked_at` timestamp with time zone
- `role` text
- `token_hash` text

Policies: `No client access to staff invites`

### platform_subscription_promos

- `active` boolean
- `code` text
- `created_at` timestamp with time zone
- `discount_percent` integer
- `expires_at` timestamp with time zone
- `id` text
- `max_uses` integer
- `updated_at` timestamp with time zone
- `used_count` integer
- `version` bigint

Policies: `platform_subscription_promos_admin`

### platform_topup_packs

- `credits` integer
- `id` text
- `label` text
- `price_ngn` integer
- `updated_at` timestamp with time zone
- `version` bigint

Policies: `platform_topup_packs_admin_write`, `platform_topup_packs_read`

### products

- `created_at` timestamp with time zone
- `description` text
- `id` uuid
- `name` text
- `price` integer
- `updated_at` timestamp with time zone
- `user_id` uuid
- `visible` boolean

Policies: `Owner insert`, `Owner or admin delete`, `Owner or admin read`, `Owner or admin update`

### profiles

- `business_name` text
- `business_type` text
- `created_at` timestamp with time zone
- `full_name` text
- `id` uuid
- `phone` text
- `site_about` text
- `site_domain` text
- `site_headline` text
- `site_published` boolean
- `updated_at` timestamp with time zone

Policies: `Own or admin profile read`, `Own or admin profile update`, `Own profile insert`

### provider_call_stats

- `calls` integer
- `errors` integer
- `hour_start` timestamp with time zone
- `last_error_at` timestamp with time zone
- `last_error_status` integer
- `max_latency_ms` integer
- `provider` text
- `total_latency_ms` bigint

Policies: `Service role manages provider stats`

### rate_limit_blocks

- `created_at` timestamp with time zone
- `hits` integer
- `id` bigint
- `ip_address` text
- `limit_value` integer
- `path` text
- `policy` text
- `scope` text
- `subject` text

### rate_limit_counters

- `bucket_key` text
- `expires_at` timestamp with time zone
- `hits` integer
- `window_start` timestamp with time zone

### scheduler_customer_consents

- `created_at` timestamp with time zone
- `customer_id` text
- `evidence` text
- `granted` boolean
- `platform` text
- `updated_at` timestamp with time zone
- `user_id` uuid

Policies: `scheduler_consent_insert`, `scheduler_consent_read`, `scheduler_consent_update`

### scheduler_heartbeat

- `detail` jsonb
- `id` text
- `last_seen_at` timestamp with time zone

Policies: `scheduler_heartbeat_admin`

### scheduler_job_history

- `created_at` timestamp with time zone
- `detail` text
- `id` uuid
- `job_id` uuid
- `revision` integer
- `status` text
- `user_id` uuid

Policies: `scheduler_history_read`

### scheduler_jobs

- `approved_at` timestamp with time zone
- `attempts` integer
- `created_at` timestamp with time zone
- `id` uuid
- `kind` text
- `last_error` text
- `lease_token` uuid
- `lease_until` timestamp with time zone
- `payload` jsonb
- `platform` text
- `provider_id` text
- `result` jsonb
- `revision` integer
- `run_at` timestamp with time zone
- `source_id` text
- `status` text
- `timezone` text
- `updated_at` timestamp with time zone
- `user_id` uuid

Policies: `scheduler_jobs_read`

### social_connections

- `access_token` text
- `account_id` text
- `account_name` text
- `created_at` timestamp with time zone
- `id` uuid
- `platform` text
- `refresh_token` text
- `status` text
- `token_expires_at` timestamp with time zone
- `updated_at` timestamp with time zone
- `user_id` uuid

Policies: `Owners or admins view connections`

### storefront_abandoned_bags

- `created_at` timestamp with time zone
- `customer_phone` text
- `id` text
- `payload` jsonb
- `phone_tail` text
- `recovery_draft_id` text
- `status` text
- `storefront_slug` text
- `total` integer
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `storefront_abandoned_bags_owner`

### storefront_analytics_daily

- `add_to_bags` bigint
- `checkout_starts` bigint
- `day_key` date
- `id` text
- `product_views` bigint
- `purchases` bigint
- `revenue` bigint
- `store_views` bigint
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `storefront_analytics_daily_owner`

### storefront_analytics_totals

- `add_to_bags` bigint
- `checkout_starts` bigint
- `product_view_counts` jsonb
- `product_views` bigint
- `purchases` bigint
- `revenue` bigint
- `store_views` bigint
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `storefront_analytics_totals_owner`

### storefront_coupons

- `active` boolean
- `code` text
- `created_at` timestamp with time zone
- `discount_type` text
- `discount_value` integer
- `expires_at` timestamp with time zone
- `id` text
- `max_uses` integer
- `min_order_amount` integer
- `payload` jsonb
- `storefront_slug` text
- `updated_at` timestamp with time zone
- `used_count` integer
- `user_id` uuid
- `version` bigint

Policies: `storefront_coupons_owner`

### storefront_governance

- `custom_domain_note` text
- `custom_domain_status` text
- `freeze_reason` text
- `frozen` boolean
- `slug` text
- `trust_approved` boolean
- `updated_at` timestamp with time zone
- `updated_by` text
- `user_id` text
- `version` bigint

Policies: `storefront_governance_admin_write`, `storefront_governance_read`

### storefront_pending_inquiries

- `acked` boolean
- `channel` text
- `created_at` timestamp with time zone
- `customer_name` text
- `customer_phone` text
- `id` text
- `message` text
- `payload` jsonb
- `storefront_slug` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `storefront_pending_inquiries_owner`

### storefront_pending_orders

- `acked` boolean
- `created_at` timestamp with time zone
- `customer_email` text
- `customer_name` text
- `customer_phone` text
- `id` text
- `order_number` integer
- `payload` jsonb
- `payment_method` text
- `payment_reference` text
- `payment_status` text
- `status` text
- `storefront_slug` text
- `total` integer
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `storefront_pending_orders_owner`

### tenant_catalog_meta

- `import_logs` jsonb
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_catalog_meta_owner`

### tenant_catalog_products

- `category` text
- `created_at` timestamp with time zone
- `id` text
- `name` text
- `payload` jsonb
- `price` integer
- `product_id` text
- `sku` text
- `stock_qty` integer
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint
- `visible` boolean

Policies: `tenant_catalog_products_owner`

### tenant_channel_configs

- `account_id` text
- `account_name` text
- `app_id` text
- `auth_provider` text
- `business_id` text
- `capabilities_snapshot` jsonb
- `coexistence_mode` boolean
- `config_id` text
- `connected` boolean
- `connection_history` jsonb
- `connection_mode` text
- `created_at` timestamp with time zone
- `encrypted_access_token` text
- `encrypted_app_secret` text
- `encrypted_refresh_token` text
- `granted_scopes` jsonb
- `handle` text
- `id` text
- `last_health_check` jsonb
- `last_token_refresh_at` timestamp with time zone
- `linked_page_id` text
- `linked_page_name` text
- `meta_user_id` text
- `metadata` jsonb
- `platform` text
- `token_expires_at` timestamp with time zone
- `token_ref` text
- `token_type` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `verify_token` text
- `version` bigint
- `waba_id` text

Policies: `tenant_channel_configs_deny_client`

### tenant_customer_profiles

- `channel` text
- `created_at` timestamp with time zone
- `display_name` text
- `email` text
- `id` text
- `payload` jsonb
- `phone` text
- `profile_key` text
- `tags` jsonb
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_customer_profiles_owner`

### tenant_external_contacts

- `asset_id` text
- `contact_key` text
- `conversation_id` text
- `display_name` text
- `external_id` text
- `first_seen_at` timestamp with time zone
- `handle` text
- `id` text
- `last_seen_at` timestamp with time zone
- `phone` text
- `provider` text
- `provider_scoped_id` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_external_contacts_owner`

### tenant_followup_drafts

- `draft_id` text
- `id` text
- `payload` jsonb
- `scheduled_for` timestamp with time zone
- `status` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_followup_drafts_owner`

### tenant_followup_policies

- `policy` jsonb
- `samples_seeded` boolean
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_followup_policies_owner`

### tenant_followup_rules

- `enabled` boolean
- `id` text
- `name` text
- `payload` jsonb
- `rule_id` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_followup_rules_owner`

### tenant_inbox_quick_replies

- `body` text
- `id` text
- `payload` jsonb
- `reply_id` text
- `shortcut` text
- `title` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_inbox_quick_replies_owner`

### tenant_inbox_staff

- `id` text
- `name` text
- `payload` jsonb
- `role` text
- `staff_id` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_inbox_staff_owner_read`, `tenant_inbox_staff_owner_write_aal2`

### tenant_inbox_suggested_replies

- `conversation_id` text
- `id` text
- `payload` jsonb
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_inbox_suggested_replies_owner`

### tenant_inbox_threads

- `asset_id` text
- `assigned_staff_id` text
- `conversation_id` text
- `customer_identity_id` text
- `id` text
- `internal_note` text
- `payload` jsonb
- `provider` text
- `provider_scoped_id` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_inbox_threads_owner`

### tenant_insights_snapshots

- `last_ai_brief` jsonb
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_insights_snapshots_owner`

### tenant_media_assets

- `created_at` timestamp with time zone
- `id` text
- `kind` text
- `mime_type` text
- `scope` text
- `size_bytes` bigint
- `storage_bucket` text
- `storage_key` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_media_assets_owner`

### tenant_order_records

- `channel` text
- `created_at` timestamp with time zone
- `customer_name` text
- `customer_phone` text
- `id` text
- `order_key` text
- `order_number` integer
- `payload` jsonb
- `payment_reference` text
- `payment_status` text
- `status` text
- `total` integer
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_order_records_owner`

### tenant_payment_transactions

- `amount_gross` integer
- `created_at` timestamp with time zone
- `currency` text
- `customer_name` text
- `customer_phone` text
- `document_key` text
- `id` text
- `merchant_net` integer
- `order_number` integer
- `payload` jsonb
- `platform_fee` integer
- `provider` text
- `reference` text
- `settlement_status` text
- `status` text
- `tx_key` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_payment_transactions_owner`

### tenant_settings

- `billing` jsonb
- `business_profile` jsonb
- `created_at` timestamp with time zone
- `credits_balance` integer
- `notifications` jsonb
- `payload` jsonb
- `payout` jsonb
- `plan_id` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_settings_owner`

### tenant_social_content_meta

- `last_synced_at` timestamp with time zone
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_social_content_meta_owner`

### tenant_social_content_posts

- `created_at` timestamp with time zone
- `id` text
- `kind` text
- `payload` jsonb
- `post_id` text
- `status` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_social_content_posts_owner`

### tenant_social_leads

- `author_name` text
- `comment_id` text
- `created_at` timestamp with time zone
- `id` text
- `lead_id` text
- `payload` jsonb
- `platform` text
- `post_id` text
- `status` text
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_social_leads_owner`

### tenant_social_leads_meta

- `suppressed_noise_count` integer
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_social_leads_meta_owner`

### tenant_storefronts

- `bank_transfer_enabled` boolean
- `banner_url` text
- `business_name` text
- `category` text
- `city` text
- `created_at` timestamp with time zone
- `currency` text
- `custom_domain` text
- `delivery_fee` integer
- `description` text
- `free_delivery_over` integer
- `logo_url` text
- `paystack_enabled` boolean
- `pixels` jsonb
- `published` boolean
- `slug` text
- `snapshot` jsonb
- `tagline` text
- `theme` jsonb
- `trust` jsonb
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint
- `whatsapp_phone` text

Policies: `tenant_storefronts_owner_all`

### tenant_workspaces

- `domain` text
- `payload` jsonb
- `updated_at` timestamp with time zone
- `user_id` uuid
- `version` bigint

Policies: `tenant_workspaces_owner`

### user_roles

- `created_at` timestamp with time zone
- `id` uuid
- `role` USER-DEFINED
- `user_id` uuid

Policies: `Admins add roles`, `Admins remove roles`, `Own or admin read roles`, `user_roles_admin_write_aal2`, `user_roles_self_or_admin_read`

### webhook_dead_letters

- `asset_id` text
- `attempts` integer
- `conversation_key` text
- `dead_lettered_at` timestamp with time zone
- `encrypted_payload` text
- `endpoint` text
- `event_kind` text
- `id` text
- `idempotency_key` text
- `job_id` text
- `last_error` text
- `max_attempts` integer
- `payload_summary` text
- `provider` text
- `raw_expires_at` timestamp with time zone
- `raw_purged_at` timestamp with time zone
- `receipt_id` text
- `replay_count` integer
- `replayed_at` timestamp with time zone
- `replayed_by` text
- `resolution_note` text
- `resolved_at` timestamp with time zone
- `tenant_slug` text
- `tenant_user_id` text
- `updated_at` timestamp with time zone
- `version` bigint

Policies: `webhook_dead_letters_deny_client`

### webhook_events

- `created_at` timestamp with time zone
- `error_message` text
- `event_type` text
- `http_status` integer
- `id` text
- `last_replayed_at` timestamp with time zone
- `payload_summary` text
- `provider` text
- `raw_payload` text
- `receipt_id` text
- `replay_count` integer
- `signature_verified` boolean
- `status` text
- `tenant_slug` text
- `tenant_user_id` text
- `updated_at` timestamp with time zone
- `version` bigint

Policies: `webhook_events_admin_read`

### webhook_idempotency_keys

- `created_at` timestamp with time zone
- `endpoint` text
- `expires_at` timestamp with time zone
- `idempotency_key` text
- `job_id` text
- `tenant_user_id` text
- `updated_at` timestamp with time zone
- `version` bigint

Policies: `webhook_idempotency_keys_deny_client`

### webhook_inbox_receipts

- `app_id` text
- `endpoint` text
- `id` text
- `items_duplicated` integer
- `items_enqueued` integer
- `items_ignored` integer
- `items_received` integer
- `provider` text
- `raw_payload_sha256` text
- `received_at` timestamp with time zone
- `signature_verified` boolean
- `tenant_slug` text
- `tenant_user_id` text
- `updated_at` timestamp with time zone
- `verified_secret_source` text
- `version` bigint
- `worker_id` text

Policies: `webhook_inbox_receipts_deny_client`

### webhook_job_attempts

- `attempt_number` integer
- `error_message` text
- `finished_at` timestamp with time zone
- `id` text
- `job_id` text
- `latency_ms` integer
- `lease_token` text
- `next_attempt_at` timestamp with time zone
- `started_at` timestamp with time zone
- `status` text
- `updated_at` timestamp with time zone
- `version` bigint
- `worker_id` text

Policies: `webhook_job_attempts_deny_client`

### webhook_queue_jobs

- `app_id` text
- `asset_id` text
- `attempts` integer
- `completed_at` timestamp with time zone
- `conversation_key` text
- `created_at` timestamp with time zone
- `dead_lettered_at` timestamp with time zone
- `encrypted_payload` text
- `endpoint` text
- `event_kind` text
- `field` text
- `id` text
- `idempotency_key` text
- `last_error` text
- `last_replayed_at` timestamp with time zone
- `last_replayed_by` text
- `latency_ms` integer
- `lease_token` text
- `locked_by` text
- `locked_until` timestamp with time zone
- `max_attempts` integer
- `next_attempt_at` timestamp with time zone
- `payload` jsonb
- `payload_summary` text
- `processing_started_at` timestamp with time zone
- `provider` text
- `raw_expires_at` timestamp with time zone
- `raw_payload_sha256` text
- `raw_purged_at` timestamp with time zone
- `receipt_id` text
- `replay_count` integer
- `sequence_no` bigint
- `signature_verified` boolean
- `status` text
- `tenant_slug` text
- `tenant_user_id` text
- `updated_at` timestamp with time zone
- `verified_secret_source` text
- `version` bigint

Policies: `webhook_queue_jobs_deny_client`

### webhook_reliability_alerts

- `code` text
- `endpoint` text
- `first_seen_at` timestamp with time zone
- `id` text
- `last_seen_at` timestamp with time zone
- `message` text
- `occurrence_count` integer
- `resolved_at` timestamp with time zone
- `severity` text
- `updated_at` timestamp with time zone
- `version` bigint

Policies: `webhook_reliability_alerts_admin`

### webhook_reliability_counters

- `completed_total` bigint
- `crash_recovered_total` bigint
- `dlq_moved_total` bigint
- `duplicate_total` bigint
- `enqueued_total` bigint
- `last_purge_at` timestamp with time zone
- `latency_samples_ms` jsonb
- `purged_payloads_total` bigint
- `received_total` bigint
- `rejects_by_reason` jsonb
- `replayed_total` bigint
- `retry_total` bigint
- `scope` text
- `unauthorized_ignored_total` bigint
- `updated_at` timestamp with time zone
- `verified_total` bigint
- `version` bigint

Policies: `webhook_reliability_counters_deny_client`

### workspace_controls

- `admin_notes` text
- `bonus_ad_days` integer
- `created_at` timestamp with time zone
- `plan` text
- `status` text
- `updated_at` timestamp with time zone
- `user_id` uuid

Policies: `Admins delete controls`, `Admins insert controls`, `Admins update controls`, `Owner or admin read controls`

## Functions

- `private.grant_emergency_super_admin`
- `private.has_role`
- `public.admin_list_users`
- `public.handle_new_profile_controls`
- `public.handle_new_user`
- `public.has_role`
- `public.rls_auto_enable`
- `public.selliboo_abort_checkout`
- `public.selliboo_activate_merchant_payout_account`
- `public.selliboo_apply_refund_provider_event`
- `public.selliboo_auth_aal`
- `public.selliboo_bump_version`
- `public.selliboo_claim_scheduler_job`
- `public.selliboo_consume_oauth_session`
- `public.selliboo_edit_scheduler_job`
- `public.selliboo_expire_inventory_reservations`
- `public.selliboo_finish_inventory`
- `public.selliboo_finish_scheduler_job`
- `public.selliboo_guard_customer_identity_immutable`
- `public.selliboo_guard_inventory_edit`
- `public.selliboo_guard_payment_order_relationship`
- `public.selliboo_guard_payout_account_history`
- `public.selliboo_guard_refund_transition`
- `public.selliboo_inventory_history`
- `public.selliboo_inventory_merchant_order_transition`
- `public.selliboo_inventory_order_transition`
- `public.selliboo_inventory_payment_transition`
- `public.selliboo_is_aal2`
- `public.selliboo_is_admin`
- `public.selliboo_next_order_number`
- `public.selliboo_rate_limit_cleanup`
- `public.selliboo_rate_limit_hit`
- `public.selliboo_record_provider_call`
- `public.selliboo_record_refund_submission`
- `public.selliboo_reserve_checkout_inventory`
- `public.selliboo_reserve_refund`
- `public.selliboo_scheduler_audit`
- `public.selliboo_schema_catalog`
- `public.selliboo_set_staff_status`
- `public.selliboo_tx_adjust_credit_ledger`
- `public.selliboo_tx_claim_webhook_job`
- `public.selliboo_tx_complete_webhook_job`
- `public.selliboo_tx_create_ad_hierarchy`
- `public.selliboo_tx_delete_tenant_data`
- `public.selliboo_tx_enqueue_webhook_batch`
- `public.selliboo_tx_fail_webhook_job`
- `public.selliboo_tx_increment_analytics`
- `public.selliboo_tx_record_checkout_bundle`
- `public.selliboo_tx_record_webhook_reject`
- `public.selliboo_tx_recover_expired_webhook_leases`
- `public.update_updated_at_column`
- `public.validate_order_customer_owner`
- `public.validate_order_status`
- `public.validate_workspace_controls`
