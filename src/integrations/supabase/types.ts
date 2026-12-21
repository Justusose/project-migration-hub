export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      admin_audit_log: {
        Row: {
          action: string
          admin_email: string | null
          admin_id: string
          after_state: Json | null
          before_state: Json | null
          created_at: string
          details: string
          id: string
          impersonated_user_id: string | null
          ip_address: string | null
          severity: string
          target_id: string
          target_type: string
        }
        ComputedFields: never
        Insert: {
          action: string
          admin_email?: string | null
          admin_id?: string
          after_state?: Json | null
          before_state?: Json | null
          created_at?: string
          details?: string
          id?: string
          impersonated_user_id?: string | null
          ip_address?: string | null
          severity?: string
          target_id?: string
          target_type?: string
        }
        Update: {
          action?: string
          admin_email?: string | null
          admin_id?: string
          after_state?: Json | null
          before_state?: Json | null
          created_at?: string
          details?: string
          id?: string
          impersonated_user_id?: string | null
          ip_address?: string | null
          severity?: string
          target_id?: string
          target_type?: string
        }
        Relationships: []
      }
      conversations: {
        Row: {
          channel: string
          created_at: string
          customer_name: string
          id: string
          mode: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          channel?: string
          created_at?: string
          customer_name: string
          id?: string
          mode?: string
          updated_at?: string
          user_id?: string
        }
        Update: {
          channel?: string
          created_at?: string
          customer_name?: string
          id?: string
          mode?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      credit_ledger: {
        Row: {
          actor_email: string | null
          actor_id: string
          balance_after: number
          created_at: string
          delta: number
          id: string
          kind: string
          reason: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          actor_email?: string | null
          actor_id: string
          balance_after: number
          created_at?: string
          delta: number
          id: string
          kind: string
          reason?: string
          user_id: string
          version?: number
        }
        Update: {
          actor_email?: string | null
          actor_id?: string
          balance_after?: number
          created_at?: string
          delta?: number
          id?: string
          kind?: string
          reason?: string
          user_id?: string
          version?: number
        }
        Relationships: []
      }
      customers: {
        Row: {
          channel: string
          created_at: string
          id: string
          name: string
          notes: string
          phone: string
          tags: string[]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          channel?: string
          created_at?: string
          id?: string
          name: string
          notes?: string
          phone?: string
          tags?: string[]
          updated_at?: string
          user_id?: string
        }
        Update: {
          channel?: string
          created_at?: string
          id?: string
          name?: string
          notes?: string
          phone?: string
          tags?: string[]
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      document_link_revocations: {
        Row: {
          created_at: string
          document_key: string
          document_type: string
          id: string
          link_id: string | null
          reason: string
          revoked_before: string | null
          revoked_by: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          document_key: string
          document_type?: string
          id?: string
          link_id?: string | null
          reason?: string
          revoked_before?: string | null
          revoked_by?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          document_key?: string
          document_type?: string
          id?: string
          link_id?: string | null
          reason?: string
          revoked_before?: string | null
          revoked_by?: string | null
          user_id?: string
        }
        Relationships: []
      }
      follow_ups: {
        Row: {
          created_at: string
          customer_name: string
          id: string
          kind: string
          message: string
          scheduled_for: string | null
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          customer_name: string
          id?: string
          kind?: string
          message: string
          scheduled_for?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Update: {
          created_at?: string
          customer_name?: string
          id?: string
          kind?: string
          message?: string
          scheduled_for?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      impersonation_sessions: {
        Row: {
          admin_email: string
          admin_id: string
          created_at: string
          expires_at: string
          id: string
          purpose: string
          reason: string
          revoked_at: string | null
          scope: string
          target_business_name: string
          target_email: string
          target_user_id: string
          ticket_ref: string
          token_hash: string
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          admin_email?: string
          admin_id: string
          created_at?: string
          expires_at: string
          id: string
          purpose?: string
          reason?: string
          revoked_at?: string | null
          scope?: string
          target_business_name?: string
          target_email?: string
          target_user_id: string
          ticket_ref?: string
          token_hash: string
          updated_at?: string
          version?: number
        }
        Update: {
          admin_email?: string
          admin_id?: string
          created_at?: string
          expires_at?: string
          id?: string
          purpose?: string
          reason?: string
          revoked_at?: string | null
          scope?: string
          target_business_name?: string
          target_email?: string
          target_user_id?: string
          ticket_ref?: string
          token_hash?: string
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      inventory_movements: {
        Row: {
          created_at: string
          id: string
          kind: string
          order_id: string
          product_id: string
          quantity: number
          reservation_id: string | null
          user_id: string
          variant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          kind: string
          order_id: string
          product_id: string
          quantity: number
          reservation_id?: string | null
          user_id: string
          variant_id?: string
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
          order_id?: string
          product_id?: string
          quantity?: number
          reservation_id?: string | null
          user_id?: string
          variant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_movements_reservation_id_fkey"
            columns: ["reservation_id"]
            isOneToOne: false
            referencedRelation: "inventory_reservations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "inventory_movements_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      inventory_reservations: {
        Row: {
          created_at: string
          expires_at: string
          id: string
          order_id: string
          product_id: string
          quantity: number
          status: string
          updated_at: string
          user_id: string
          variant_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          expires_at: string
          id?: string
          order_id: string
          product_id: string
          quantity: number
          status?: string
          updated_at?: string
          user_id: string
          variant_id?: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          id?: string
          order_id?: string
          product_id?: string
          quantity?: number
          status?: string
          updated_at?: string
          user_id?: string
          variant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "inventory_reservations_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      merchant_appeals: {
        Row: {
          appeal_message: string
          created_at: string
          id: string
          merchant_email: string
          merchant_name: string
          resolution_notes: string
          resolved_at: string | null
          resolved_by: string | null
          resolved_by_email: string | null
          status: string
          suspension_reason: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          appeal_message: string
          created_at?: string
          id: string
          merchant_email?: string
          merchant_name?: string
          resolution_notes?: string
          resolved_at?: string | null
          resolved_by?: string | null
          resolved_by_email?: string | null
          status?: string
          suspension_reason?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          appeal_message?: string
          created_at?: string
          id?: string
          merchant_email?: string
          merchant_name?: string
          resolution_notes?: string
          resolved_at?: string | null
          resolved_by?: string | null
          resolved_by_email?: string | null
          status?: string
          suspension_reason?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: []
      }
      merchant_mfa_recovery_codes: {
        Row: {
          batch_id: string
          code_hash: string
          created_at: string
          id: string
          updated_at: string
          used_at: string | null
          used_ip: string | null
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          batch_id: string
          code_hash: string
          created_at?: string
          id?: string
          updated_at?: string
          used_at?: string | null
          used_ip?: string | null
          user_id: string
          version?: number
        }
        Update: {
          batch_id?: string
          code_hash?: string
          created_at?: string
          id?: string
          updated_at?: string
          used_at?: string | null
          used_ip?: string | null
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "merchant_mfa_recovery_codes_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      merchant_order_counters: {
        Row: {
          last_number: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          last_number?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          last_number?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      merchant_payout_account_history: {
        Row: {
          action: string
          actor_user_id: string
          created_at: string
          id: string
          new_subaccount_code: string
          payout_account_id: string
          previous_details: NonNullable<Json>
          previous_subaccount_code: string | null
          step_up_method: string
          step_up_verified_at: string
          user_id: string
          verified_details: NonNullable<Json>
          version: number
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_user_id: string
          created_at?: string
          id?: string
          new_subaccount_code: string
          payout_account_id: string
          previous_details?: NonNullable<Json>
          previous_subaccount_code?: string | null
          step_up_method?: string
          step_up_verified_at: string
          user_id: string
          verified_details?: NonNullable<Json>
          version?: number
        }
        Update: {
          action?: string
          actor_user_id?: string
          created_at?: string
          id?: string
          new_subaccount_code?: string
          payout_account_id?: string
          previous_details?: NonNullable<Json>
          previous_subaccount_code?: string | null
          step_up_method?: string
          step_up_verified_at?: string
          user_id?: string
          verified_details?: NonNullable<Json>
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "merchant_payout_account_history_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "merchant_payout_account_history_payout_account_id_fkey"
            columns: ["payout_account_id"]
            isOneToOne: false
            referencedRelation: "merchant_payout_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "merchant_payout_account_history_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      merchant_payout_accounts: {
        Row: {
          account_name: string
          account_number_masked: string
          bank_code: string
          bank_name: string
          business_name: string
          created_at: string
          currency: string
          id: string
          last_remote_check_at: string
          provider: string
          remote_evidence: NonNullable<Json>
          status: string
          step_up_verified_at: string
          subaccount_code: string
          updated_at: string
          user_id: string
          verified_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          account_name?: string
          account_number_masked: string
          bank_code?: string
          bank_name?: string
          business_name: string
          created_at?: string
          currency?: string
          id?: string
          last_remote_check_at: string
          provider?: string
          remote_evidence?: NonNullable<Json>
          status?: string
          step_up_verified_at: string
          subaccount_code: string
          updated_at?: string
          user_id: string
          verified_at: string
          version?: number
        }
        Update: {
          account_name?: string
          account_number_masked?: string
          bank_code?: string
          bank_name?: string
          business_name?: string
          created_at?: string
          currency?: string
          id?: string
          last_remote_check_at?: string
          provider?: string
          remote_evidence?: NonNullable<Json>
          status?: string
          step_up_verified_at?: string
          subaccount_code?: string
          updated_at?: string
          user_id?: string
          verified_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "merchant_payout_accounts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      merchant_rate_limits: {
        Row: {
          active: boolean
          created_at: string
          created_by: string | null
          id: string
          max_requests: number
          note: string
          period: string
          policy: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          id?: string
          max_requests: number
          note?: string
          period: string
          policy?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          active?: boolean
          created_at?: string
          created_by?: string | null
          id?: string
          max_requests?: number
          note?: string
          period?: string
          policy?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "merchant_rate_limits_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      merchant_security_notifications: {
        Row: {
          body: string
          created_at: string
          id: string
          kind: string
          metadata: NonNullable<Json>
          read_at: string | null
          title: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          body: string
          created_at?: string
          id?: string
          kind: string
          metadata?: NonNullable<Json>
          read_at?: string | null
          title: string
          user_id: string
          version?: number
        }
        Update: {
          body?: string
          created_at?: string
          id?: string
          kind?: string
          metadata?: NonNullable<Json>
          read_at?: string | null
          title?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "merchant_security_notifications_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      messages: {
        Row: {
          body: string
          conversation_id: string
          created_at: string
          id: string
          sender: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          body: string
          conversation_id: string
          created_at?: string
          id?: string
          sender?: string
          user_id?: string
        }
        Update: {
          body?: string
          conversation_id?: string
          created_at?: string
          id?: string
          sender?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "messages_conversation_id_fkey"
            columns: ["conversation_id"]
            isOneToOne: false
            referencedRelation: "conversations"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_ad_accounts: {
        Row: {
          access_tier: string
          account_status: number
          ad_account_id: string
          amount_spent_minor: number | null
          balance_minor: number | null
          business_id: string | null
          business_name: string | null
          currency: string
          disable_reason: number | null
          funding_source_display: string | null
          funding_source_type: number | null
          has_payment_method: boolean | null
          id: string
          is_prepay_account: boolean | null
          last_synced_at: string | null
          min_daily_budget_minor: number | null
          name: string
          selected: boolean
          spend_cap_minor: number | null
          timezone_name: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          access_tier?: string
          account_status?: number
          ad_account_id: string
          amount_spent_minor?: number | null
          balance_minor?: number | null
          business_id?: string | null
          business_name?: string | null
          currency?: string
          disable_reason?: number | null
          funding_source_display?: string | null
          funding_source_type?: number | null
          has_payment_method?: boolean | null
          id: string
          is_prepay_account?: boolean | null
          last_synced_at?: string | null
          min_daily_budget_minor?: number | null
          name: string
          selected?: boolean
          spend_cap_minor?: number | null
          timezone_name?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          access_tier?: string
          account_status?: number
          ad_account_id?: string
          amount_spent_minor?: number | null
          balance_minor?: number | null
          business_id?: string | null
          business_name?: string | null
          currency?: string
          disable_reason?: number | null
          funding_source_display?: string | null
          funding_source_type?: number | null
          has_payment_method?: boolean | null
          id?: string
          is_prepay_account?: boolean | null
          last_synced_at?: string | null
          min_daily_budget_minor?: number | null
          name?: string
          selected?: boolean
          spend_cap_minor?: number | null
          timezone_name?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_ad_accounts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_ad_actions: {
        Row: {
          action: string
          actor_email: string
          actor_id: string
          ad_account_id: string
          after_state: NonNullable<Json>
          before_state: NonNullable<Json>
          confirmed_spend_modal: boolean
          created_at: string
          entity_id: string
          entity_type: string
          id: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_email?: string
          actor_id: string
          ad_account_id: string
          after_state?: NonNullable<Json>
          before_state?: NonNullable<Json>
          confirmed_spend_modal?: boolean
          created_at?: string
          entity_id: string
          entity_type: string
          id: string
          user_id: string
          version?: number
        }
        Update: {
          action?: string
          actor_email?: string
          actor_id?: string
          ad_account_id?: string
          after_state?: NonNullable<Json>
          before_state?: NonNullable<Json>
          confirmed_spend_modal?: boolean
          created_at?: string
          entity_id?: string
          entity_type?: string
          id?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_ad_actions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_ad_campaigns: {
        Row: {
          ad_account_id: string
          clicks: number
          created_at: string
          currency: string
          daily_budget_minor: number
          id: string
          impressions: number
          meta_campaign_id: string | null
          name: string
          objective: string
          page_id: string
          special_ad_categories: NonNullable<Json>
          spend_minor: number
          status: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          ad_account_id: string
          clicks?: number
          created_at?: string
          currency?: string
          daily_budget_minor?: number
          id: string
          impressions?: number
          meta_campaign_id?: string | null
          name: string
          objective: string
          page_id: string
          special_ad_categories?: NonNullable<Json>
          spend_minor?: number
          status?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          ad_account_id?: string
          clicks?: number
          created_at?: string
          currency?: string
          daily_budget_minor?: number
          id?: string
          impressions?: number
          meta_campaign_id?: string | null
          name?: string
          objective?: string
          page_id?: string
          special_ad_categories?: NonNullable<Json>
          spend_minor?: number
          status?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_ad_campaigns_account_fk"
            columns: ["user_id", "ad_account_id"]
            isOneToOne: false
            referencedRelation: "meta_ad_accounts"
            referencedColumns: ["user_id", "ad_account_id"]
          },
          {
            foreignKeyName: "meta_ad_campaigns_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_ad_sets: {
        Row: {
          ad_account_id: string
          billing_event: string
          campaign_id: string
          created_at: string
          daily_budget_minor: number
          id: string
          meta_ad_set_id: string | null
          name: string
          optimization_goal: string
          status: string
          targeting_summary: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          ad_account_id: string
          billing_event?: string
          campaign_id: string
          created_at?: string
          daily_budget_minor?: number
          id: string
          meta_ad_set_id?: string | null
          name: string
          optimization_goal?: string
          status?: string
          targeting_summary?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          ad_account_id?: string
          billing_event?: string
          campaign_id?: string
          created_at?: string
          daily_budget_minor?: number
          id?: string
          meta_ad_set_id?: string | null
          name?: string
          optimization_goal?: string
          status?: string
          targeting_summary?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_ad_sets_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "meta_ad_campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "meta_ad_sets_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_ads: {
        Row: {
          ad_account_id: string
          ad_set_id: string
          campaign_id: string
          created_at: string
          destination_url: string
          headline: string
          id: string
          instagram_actor_id: string | null
          media_url: string | null
          meta_ad_id: string | null
          name: string
          page_id: string
          partnership_content_id: string | null
          primary_text: string
          status: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          ad_account_id: string
          ad_set_id: string
          campaign_id: string
          created_at?: string
          destination_url?: string
          headline?: string
          id: string
          instagram_actor_id?: string | null
          media_url?: string | null
          meta_ad_id?: string | null
          name: string
          page_id: string
          partnership_content_id?: string | null
          primary_text?: string
          status?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          ad_account_id?: string
          ad_set_id?: string
          campaign_id?: string
          created_at?: string
          destination_url?: string
          headline?: string
          id?: string
          instagram_actor_id?: string | null
          media_url?: string | null
          meta_ad_id?: string | null
          name?: string
          page_id?: string
          partnership_content_id?: string | null
          primary_text?: string
          status?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_ads_ad_set_id_fkey"
            columns: ["ad_set_id"]
            isOneToOne: false
            referencedRelation: "meta_ad_sets"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "meta_ads_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "meta_ad_campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "meta_ads_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_approval_registry: {
        Row: {
          build_sha: string
          capability_code: string
          capability_index: number
          code_review_status: string
          evidence_ready: boolean
          external_meta_status: string
          negative_test_passed: boolean
          positive_test_passed: boolean
          reviewer_notes: string
          sanitized_test_asset_alias: string
          server_gate_verified: boolean
          ui_verified: boolean
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          build_sha?: string
          capability_code: string
          capability_index: number
          code_review_status?: string
          evidence_ready?: boolean
          external_meta_status?: string
          negative_test_passed?: boolean
          positive_test_passed?: boolean
          reviewer_notes?: string
          sanitized_test_asset_alias?: string
          server_gate_verified?: boolean
          ui_verified?: boolean
          updated_at?: string
          version?: number
        }
        Update: {
          build_sha?: string
          capability_code?: string
          capability_index?: number
          code_review_status?: string
          evidence_ready?: boolean
          external_meta_status?: string
          negative_test_passed?: boolean
          positive_test_passed?: boolean
          reviewer_notes?: string
          sanitized_test_asset_alias?: string
          server_gate_verified?: boolean
          ui_verified?: boolean
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      meta_asset_registry: {
        Row: {
          api_version: string
          asset_id: string
          asset_type: string
          coexistence_mode: boolean
          currency: string | null
          declined_scopes: NonNullable<Json>
          granted_scopes: NonNullable<Json>
          handle: string | null
          id: string
          last_checked_at: string | null
          last_error_code: string | null
          last_error_message: string | null
          linked_page_id: string | null
          name: string
          parent_business_id: string | null
          provider: string
          quality_rating: string | null
          selected: boolean
          state: string
          tasks: NonNullable<Json>
          timezone_name: string | null
          token_expires_at: string | null
          updated_at: string
          user_id: string
          verified_name: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          api_version?: string
          asset_id: string
          asset_type: string
          coexistence_mode?: boolean
          currency?: string | null
          declined_scopes?: NonNullable<Json>
          granted_scopes?: NonNullable<Json>
          handle?: string | null
          id: string
          last_checked_at?: string | null
          last_error_code?: string | null
          last_error_message?: string | null
          linked_page_id?: string | null
          name?: string
          parent_business_id?: string | null
          provider: string
          quality_rating?: string | null
          selected?: boolean
          state?: string
          tasks?: NonNullable<Json>
          timezone_name?: string | null
          token_expires_at?: string | null
          updated_at?: string
          user_id: string
          verified_name?: string | null
          version?: number
        }
        Update: {
          api_version?: string
          asset_id?: string
          asset_type?: string
          coexistence_mode?: boolean
          currency?: string | null
          declined_scopes?: NonNullable<Json>
          granted_scopes?: NonNullable<Json>
          handle?: string | null
          id?: string
          last_checked_at?: string | null
          last_error_code?: string | null
          last_error_message?: string | null
          linked_page_id?: string | null
          name?: string
          parent_business_id?: string | null
          provider?: string
          quality_rating?: string | null
          selected?: boolean
          state?: string
          tasks?: NonNullable<Json>
          timezone_name?: string | null
          token_expires_at?: string | null
          updated_at?: string
          user_id?: string
          verified_name?: string | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_asset_registry_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_consent_records: {
        Row: {
          channel: string
          contact_key: string
          granted: boolean
          id: string
          opted_out_at: string | null
          purpose: string
          source: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          channel: string
          contact_key: string
          granted?: boolean
          id: string
          opted_out_at?: string | null
          purpose: string
          source?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          channel?: string
          contact_key?: string
          granted?: boolean
          id?: string
          opted_out_at?: string | null
          purpose?: string
          source?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_consent_records_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_contact_identities: {
        Row: {
          asset_id: string
          avatar_url: string | null
          cached_at: string
          display_name: string
          expires_at: string
          id: string
          profile_access_available: boolean
          provider: string
          scoped_user_id: string
          updated_at: string
          user_id: string
          username: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          asset_id: string
          avatar_url?: string | null
          cached_at?: string
          display_name?: string
          expires_at: string
          id: string
          profile_access_available?: boolean
          provider: string
          scoped_user_id: string
          updated_at?: string
          user_id: string
          username?: string | null
          version?: number
        }
        Update: {
          asset_id?: string
          avatar_url?: string | null
          cached_at?: string
          display_name?: string
          expires_at?: string
          id?: string
          profile_access_available?: boolean
          provider?: string
          scoped_user_id?: string
          updated_at?: string
          user_id?: string
          username?: string | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_contact_identities_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_conversion_configs: {
        Row: {
          dataset_id: string
          enabled: boolean
          id: string
          instagram_account_id: string
          lawful_consent_basis_confirmed: boolean
          mappings: NonNullable<Json>
          page_id: string
          test_event_code: string | null
          test_mode: boolean
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          dataset_id: string
          enabled?: boolean
          id: string
          instagram_account_id: string
          lawful_consent_basis_confirmed?: boolean
          mappings?: NonNullable<Json>
          page_id: string
          test_event_code?: string | null
          test_mode?: boolean
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          dataset_id?: string
          enabled?: boolean
          id?: string
          instagram_account_id?: string
          lawful_consent_basis_confirmed?: boolean
          mappings?: NonNullable<Json>
          page_id?: string
          test_event_code?: string | null
          test_mode?: boolean
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_conversion_configs_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_conversion_outbox: {
        Row: {
          attempts: number
          created_at: string
          currency: string
          dataset_id: string
          event_id: string
          event_name: string
          fbtrace_id: string | null
          id: string
          last_error: string | null
          order_id: string | null
          order_number: number | null
          page_id: string
          psid_or_igsid_masked: string
          status: string
          test_mode: boolean
          updated_at: string
          user_id: string
          value_ngn: number | null
          version: number
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          created_at?: string
          currency?: string
          dataset_id: string
          event_id: string
          event_name: string
          fbtrace_id?: string | null
          id: string
          last_error?: string | null
          order_id?: string | null
          order_number?: number | null
          page_id: string
          psid_or_igsid_masked?: string
          status?: string
          test_mode?: boolean
          updated_at?: string
          user_id: string
          value_ngn?: number | null
          version?: number
        }
        Update: {
          attempts?: number
          created_at?: string
          currency?: string
          dataset_id?: string
          event_id?: string
          event_name?: string
          fbtrace_id?: string | null
          id?: string
          last_error?: string | null
          order_id?: string | null
          order_number?: number | null
          page_id?: string
          psid_or_igsid_masked?: string
          status?: string
          test_mode?: boolean
          updated_at?: string
          user_id?: string
          value_ngn?: number | null
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_conversion_outbox_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_deletion_requests: {
        Row: {
          completed_at: string | null
          confirmation_code: string
          created_at: string
          id: string
          meta_user_id: string
          purged_domains: NonNullable<Json>
          source: string
          status: string
          user_id: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          completed_at?: string | null
          confirmation_code: string
          created_at?: string
          id: string
          meta_user_id: string
          purged_domains?: NonNullable<Json>
          source?: string
          status?: string
          user_id?: string | null
          version?: number
        }
        Update: {
          completed_at?: string | null
          confirmation_code?: string
          created_at?: string
          id?: string
          meta_user_id?: string
          purged_domains?: NonNullable<Json>
          source?: string
          status?: string
          user_id?: string | null
          version?: number
        }
        Relationships: []
      }
      meta_discovery_sessions: {
        Row: {
          assets: NonNullable<Json>
          businesses: NonNullable<Json>
          channel: string
          created_at: string
          encrypted_asset_tokens: NonNullable<Json>
          expires_at: string
          id: string
          meta_user_id: string | null
          payload: NonNullable<Json>
          status: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          assets?: NonNullable<Json>
          businesses?: NonNullable<Json>
          channel: string
          created_at?: string
          encrypted_asset_tokens?: NonNullable<Json>
          expires_at: string
          id: string
          meta_user_id?: string | null
          payload?: NonNullable<Json>
          status?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          assets?: NonNullable<Json>
          businesses?: NonNullable<Json>
          channel?: string
          created_at?: string
          encrypted_asset_tokens?: NonNullable<Json>
          expires_at?: string
          id?: string
          meta_user_id?: string | null
          payload?: NonNullable<Json>
          status?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_discovery_sessions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_grants: {
        Row: {
          asset_id: string
          declined_scopes: NonNullable<Json>
          feature_approvals: NonNullable<Json>
          granted_scopes: NonNullable<Json>
          id: string
          missing_tasks: NonNullable<Json>
          provider: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          asset_id: string
          declined_scopes?: NonNullable<Json>
          feature_approvals?: NonNullable<Json>
          granted_scopes?: NonNullable<Json>
          id: string
          missing_tasks?: NonNullable<Json>
          provider: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          asset_id?: string
          declined_scopes?: NonNullable<Json>
          feature_approvals?: NonNullable<Json>
          granted_scopes?: NonNullable<Json>
          id?: string
          missing_tasks?: NonNullable<Json>
          provider?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_grants_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_human_agent_replies: {
        Row: {
          agent_label: string
          agent_user_id: string
          asset_id: string
          conversation_id: string
          created_at: string
          delivery_status: string
          id: string
          message_preview: string
          provider: string
          remote_message_id: string | null
          support_reason: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          agent_label?: string
          agent_user_id: string
          asset_id: string
          conversation_id: string
          created_at?: string
          delivery_status: string
          id: string
          message_preview?: string
          provider: string
          remote_message_id?: string | null
          support_reason: string
          user_id: string
          version?: number
        }
        Update: {
          agent_label?: string
          agent_user_id?: string
          asset_id?: string
          conversation_id?: string
          created_at?: string
          delivery_status?: string
          id?: string
          message_preview?: string
          provider?: string
          remote_message_id?: string | null
          support_reason?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_human_agent_replies_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_insight_snapshots: {
        Row: {
          asset_id: string
          fetched_at: string
          id: string
          metric_key: string
          payload: NonNullable<Json>
          platform: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          asset_id: string
          fetched_at?: string
          id: string
          metric_key: string
          payload?: NonNullable<Json>
          platform: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          asset_id?: string
          fetched_at?: string
          id?: string
          metric_key?: string
          payload?: NonNullable<Json>
          platform?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_insight_snapshots_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_lead_forms: {
        Row: {
          created_at: string
          field_mappings: NonNullable<Json>
          form_id: string
          form_name: string
          id: string
          last_synced_at: string | null
          leads_count: number
          page_id: string
          page_name: string
          retention_notice_confirmed: boolean
          status: string
          subscribed: boolean
          sync_cursor: string | null
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          field_mappings?: NonNullable<Json>
          form_id: string
          form_name?: string
          id: string
          last_synced_at?: string | null
          leads_count?: number
          page_id: string
          page_name?: string
          retention_notice_confirmed?: boolean
          status?: string
          subscribed?: boolean
          sync_cursor?: string | null
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          created_at?: string
          field_mappings?: NonNullable<Json>
          form_id?: string
          form_name?: string
          id?: string
          last_synced_at?: string | null
          leads_count?: number
          page_id?: string
          page_name?: string
          retention_notice_confirmed?: boolean
          status?: string
          subscribed?: boolean
          sync_cursor?: string | null
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_lead_forms_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_linked_identity: {
        Row: {
          avatar_url: string | null
          display_name: string
          email: string | null
          email_declined: boolean
          id: string
          linked_at: string
          meta_user_id: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          avatar_url?: string | null
          display_name?: string
          email?: string | null
          email_declined?: boolean
          id: string
          linked_at?: string
          meta_user_id: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          avatar_url?: string | null
          display_name?: string
          email?: string | null
          email_declined?: boolean
          id?: string
          linked_at?: string
          meta_user_id?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_linked_identity_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_notification_rules: {
        Row: {
          enabled: boolean
          id: string
          provider: string
          require_explicit_consent: boolean
          template_name: string
          trigger: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          enabled?: boolean
          id: string
          provider: string
          require_explicit_consent?: boolean
          template_name: string
          trigger: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          enabled?: boolean
          id?: string
          provider?: string
          require_explicit_consent?: boolean
          template_name?: string
          trigger?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_notification_rules_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_page_mentions: {
        Row: {
          author_id: string | null
          author_name: string
          created_at: string
          id: string
          mention_post_id: string
          message: string
          page_id: string
          page_name: string
          permalink_url: string | null
          replied: boolean
          reply_message: string | null
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          author_id?: string | null
          author_name?: string
          created_at?: string
          id: string
          mention_post_id: string
          message?: string
          page_id: string
          page_name?: string
          permalink_url?: string | null
          replied?: boolean
          reply_message?: string | null
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          author_id?: string | null
          author_name?: string
          created_at?: string
          id?: string
          mention_post_id?: string
          message?: string
          page_id?: string
          page_name?: string
          permalink_url?: string | null
          replied?: boolean
          reply_message?: string | null
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_page_mentions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_paid_leads: {
        Row: {
          ad_id: string | null
          ad_name: string | null
          answers: NonNullable<Json>
          campaign_id: string | null
          campaign_name: string | null
          contact_preview: NonNullable<Json>
          created_at: string
          customer_id: string | null
          encrypted_contact_payload: string
          form_id: string
          form_name: string
          full_name: string
          id: string
          leadgen_id: string
          marketing_consent_granted: boolean
          order_number: number | null
          page_id: string
          source: string
          status: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          ad_id?: string | null
          ad_name?: string | null
          answers?: NonNullable<Json>
          campaign_id?: string | null
          campaign_name?: string | null
          contact_preview?: NonNullable<Json>
          created_at?: string
          customer_id?: string | null
          encrypted_contact_payload: string
          form_id: string
          form_name?: string
          full_name?: string
          id: string
          leadgen_id: string
          marketing_consent_granted?: boolean
          order_number?: number | null
          page_id: string
          source?: string
          status?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          ad_id?: string | null
          ad_name?: string | null
          answers?: NonNullable<Json>
          campaign_id?: string | null
          campaign_name?: string | null
          contact_preview?: NonNullable<Json>
          created_at?: string
          customer_id?: string | null
          encrypted_contact_payload?: string
          form_id?: string
          form_name?: string
          full_name?: string
          id?: string
          leadgen_id?: string
          marketing_consent_granted?: boolean
          order_number?: number | null
          page_id?: string
          source?: string
          status?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_paid_leads_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_partnership_grants: {
        Row: {
          allowlist_status: string
          brand_page_id: string
          brand_page_name: string
          caption_preview: string
          content_id: string
          creator_handle: string
          creator_id: string
          grant_status: string
          id: string
          permalink_url: string | null
          requested_at: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          allowlist_status?: string
          brand_page_id: string
          brand_page_name?: string
          caption_preview?: string
          content_id: string
          creator_handle?: string
          creator_id?: string
          grant_status?: string
          id: string
          permalink_url?: string | null
          requested_at?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          allowlist_status?: string
          brand_page_id?: string
          brand_page_name?: string
          caption_preview?: string
          content_id?: string
          creator_handle?: string
          creator_id?: string
          grant_status?: string
          id?: string
          permalink_url?: string | null
          requested_at?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_partnership_grants_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_rate_limit_snapshots: {
        Row: {
          ad_account_util_pct: number
          call_count_pct: number
          id: string
          total_cpu_time_pct: number
          total_time_pct: number
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          ad_account_util_pct?: number
          call_count_pct?: number
          id?: string
          total_cpu_time_pct?: number
          total_time_pct?: number
          updated_at?: string
          version?: number
        }
        Update: {
          ad_account_util_pct?: number
          call_count_pct?: number
          id?: string
          total_cpu_time_pct?: number
          total_time_pct?: number
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      meta_scheduled_posts: {
        Row: {
          attempt_count: number
          caption: string
          channel_results: NonNullable<Json>
          created_at: string
          id: string
          idempotency_key: string
          last_error: string | null
          media_type: string
          media_urls: NonNullable<Json>
          mention_page_ids: NonNullable<Json>
          post_id: string
          scheduled_for: string
          status: string
          targets: NonNullable<Json>
          timezone: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          attempt_count?: number
          caption?: string
          channel_results?: NonNullable<Json>
          created_at?: string
          id: string
          idempotency_key: string
          last_error?: string | null
          media_type?: string
          media_urls?: NonNullable<Json>
          mention_page_ids?: NonNullable<Json>
          post_id: string
          scheduled_for: string
          status?: string
          targets?: NonNullable<Json>
          timezone?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          attempt_count?: number
          caption?: string
          channel_results?: NonNullable<Json>
          created_at?: string
          id?: string
          idempotency_key?: string
          last_error?: string | null
          media_type?: string
          media_urls?: NonNullable<Json>
          mention_page_ids?: NonNullable<Json>
          post_id?: string
          scheduled_for?: string
          status?: string
          targets?: NonNullable<Json>
          timezone?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_scheduled_posts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_subscription_state: {
        Row: {
          asset_id: string
          asset_type: string
          healthy: boolean
          id: string
          last_error: string | null
          last_webhook_at: string | null
          payload: NonNullable<Json>
          subscribed_fields: NonNullable<Json>
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          asset_id: string
          asset_type: string
          healthy?: boolean
          id: string
          last_error?: string | null
          last_webhook_at?: string | null
          payload?: NonNullable<Json>
          subscribed_fields?: NonNullable<Json>
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          asset_id?: string
          asset_type?: string
          healthy?: boolean
          id?: string
          last_error?: string | null
          last_webhook_at?: string | null
          payload?: NonNullable<Json>
          subscribed_fields?: NonNullable<Json>
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_subscription_state_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_token_vault: {
        Row: {
          asset_id: string
          encrypted_token: string
          id: string
          provider: string
          token_expires_at: string | null
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          asset_id: string
          encrypted_token: string
          id: string
          provider: string
          token_expires_at?: string | null
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          asset_id?: string
          encrypted_token?: string
          id?: string
          provider?: string
          token_expires_at?: string | null
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_token_vault_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_utility_templates: {
        Row: {
          body_text: string
          button_label: string | null
          button_url_pattern: string | null
          category: string
          created_at: string
          example_values: NonNullable<Json>
          id: string
          language: string
          meta_template_id: string | null
          name: string
          page_id: string
          rejection_reason: string | null
          source: string
          status: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          body_text: string
          button_label?: string | null
          button_url_pattern?: string | null
          category?: string
          created_at?: string
          example_values?: NonNullable<Json>
          id: string
          language?: string
          meta_template_id?: string | null
          name: string
          page_id: string
          rejection_reason?: string | null
          source?: string
          status?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          body_text?: string
          button_label?: string | null
          button_url_pattern?: string | null
          category?: string
          created_at?: string
          example_values?: NonNullable<Json>
          id?: string
          language?: string
          meta_template_id?: string | null
          name?: string
          page_id?: string
          rejection_reason?: string | null
          source?: string
          status?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_utility_templates_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      meta_webhook_alerts: {
        Row: {
          asset_id: string
          asset_type: string
          code: string
          created_at: string
          id: string
          message: string
          payload: NonNullable<Json>
          severity: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          asset_id?: string
          asset_type?: string
          code?: string
          created_at?: string
          id: string
          message?: string
          payload?: NonNullable<Json>
          severity?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          asset_id?: string
          asset_type?: string
          code?: string
          created_at?: string
          id?: string
          message?: string
          payload?: NonNullable<Json>
          severity?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "meta_webhook_alerts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      oauth_sessions: {
        Row: {
          channel: string
          consumed_at: string | null
          created_at: string
          encrypted_pkce_verifier: string | null
          expires_at: string
          nonce: string
          state_digest: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          channel: string
          consumed_at?: string | null
          created_at?: string
          encrypted_pkce_verifier?: string | null
          expires_at: string
          nonce: string
          state_digest: string
          updated_at?: string
          user_id: string
        }
        Update: {
          channel?: string
          consumed_at?: string | null
          created_at?: string
          encrypted_pkce_verifier?: string | null
          expires_at?: string
          nonce?: string
          state_digest?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      ops_alerts: {
        Row: {
          acknowledged_at: string | null
          acknowledged_by: string | null
          area: string
          check_key: string
          created_at: string
          detail: string
          first_seen_at: string
          id: string
          last_notified_at: string | null
          last_seen_at: string
          notify_count: number
          notify_last_result: string
          resolved_at: string | null
          severity: string
          status: string
          title: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          acknowledged_at?: string | null
          acknowledged_by?: string | null
          area: string
          check_key: string
          created_at?: string
          detail?: string
          first_seen_at?: string
          id?: string
          last_notified_at?: string | null
          last_seen_at?: string
          notify_count?: number
          notify_last_result?: string
          resolved_at?: string | null
          severity?: string
          status?: string
          title: string
          updated_at?: string
        }
        Update: {
          acknowledged_at?: string | null
          acknowledged_by?: string | null
          area?: string
          check_key?: string
          created_at?: string
          detail?: string
          first_seen_at?: string
          id?: string
          last_notified_at?: string | null
          last_seen_at?: string
          notify_count?: number
          notify_last_result?: string
          resolved_at?: string | null
          severity?: string
          status?: string
          title?: string
          updated_at?: string
        }
        Relationships: []
      }
      orders: {
        Row: {
          channel: string
          created_at: string
          customer_id: string | null
          customer_name: string
          id: string
          items: string
          order_number: number
          status: string
          total: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          channel?: string
          created_at?: string
          customer_id?: string | null
          customer_name: string
          id?: string
          items: string
          order_number: number
          status?: string
          total?: number
          updated_at?: string
          user_id?: string
        }
        Update: {
          channel?: string
          created_at?: string
          customer_id?: string | null
          customer_name?: string
          id?: string
          items?: string
          order_number?: number
          status?: string
          total?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "orders_customer_id_fkey"
            columns: ["customer_id"]
            isOneToOne: false
            referencedRelation: "customers"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_refunds: {
        Row: {
          amount: number
          created_at: string
          failure_reason: string
          id: string
          idempotency_key: string
          payment_key: string
          provider_refund_id: string | null
          reason: string
          status: string
          transaction_reference: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          failure_reason?: string
          id?: string
          idempotency_key: string
          payment_key: string
          provider_refund_id?: string | null
          reason?: string
          status?: string
          transaction_reference: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          amount?: number
          created_at?: string
          failure_reason?: string
          id?: string
          idempotency_key?: string
          payment_key?: string
          provider_refund_id?: string | null
          reason?: string
          status?: string
          transaction_reference?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "payment_refunds_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_broadcast_dismissals: {
        Row: {
          broadcast_id: string
          dismissed_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          broadcast_id: string
          dismissed_at?: string
          user_id: string
          version?: number
        }
        Update: {
          broadcast_id?: string
          dismissed_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "platform_broadcast_dismissals_broadcast_id_fkey"
            columns: ["broadcast_id"]
            isOneToOne: false
            referencedRelation: "platform_broadcasts"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_broadcasts: {
        Row: {
          active: boolean
          body: string
          created_at: string
          created_by: string
          created_by_email: string | null
          dismissed_by: NonNullable<Json>
          dismissible: boolean
          expires_at: string | null
          id: string
          severity: string
          target_plan: string
          target_status: string
          target_user_id: string | null
          title: string
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          body: string
          created_at?: string
          created_by: string
          created_by_email?: string | null
          dismissed_by?: NonNullable<Json>
          dismissible?: boolean
          expires_at?: string | null
          id: string
          severity?: string
          target_plan?: string
          target_status?: string
          target_user_id?: string | null
          title: string
          updated_at?: string
          version?: number
        }
        Update: {
          active?: boolean
          body?: string
          created_at?: string
          created_by?: string
          created_by_email?: string | null
          dismissed_by?: NonNullable<Json>
          dismissible?: boolean
          expires_at?: string | null
          id?: string
          severity?: string
          target_plan?: string
          target_status?: string
          target_user_id?: string | null
          title?: string
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      platform_fee_overrides: {
        Row: {
          fee_percent: number
          updated_at: string
          updated_by: string | null
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          fee_percent: number
          updated_at?: string
          updated_by?: string | null
          user_id: string
          version?: number
        }
        Update: {
          fee_percent?: number
          updated_at?: string
          updated_by?: string | null
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "platform_fee_overrides_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_plans: {
        Row: {
          ad_days: number
          audience: string
          channels_summary: string
          features: NonNullable<Json>
          highlight: boolean
          id: string
          monthly_credits: number
          name: string
          price: number
          promos: NonNullable<Json>
          seats: string
          tagline: string
          topup_packs: NonNullable<Json>
          updated_at: string
          updated_by: string | null
          version: number
        }
        ComputedFields: never
        Insert: {
          ad_days?: number
          audience?: string
          channels_summary?: string
          features?: NonNullable<Json>
          highlight?: boolean
          id: string
          monthly_credits?: number
          name: string
          price?: number
          promos?: NonNullable<Json>
          seats?: string
          tagline?: string
          topup_packs?: NonNullable<Json>
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Update: {
          ad_days?: number
          audience?: string
          channels_summary?: string
          features?: NonNullable<Json>
          highlight?: boolean
          id?: string
          monthly_credits?: number
          name?: string
          price?: number
          promos?: NonNullable<Json>
          seats?: string
          tagline?: string
          topup_packs?: NonNullable<Json>
          updated_at?: string
          updated_by?: string | null
          version?: number
        }
        Relationships: []
      }
      platform_settings: {
        Row: {
          custom_fee_overrides: NonNullable<Json>
          default_platform_fee_percent: number
          disable_new_signups: boolean
          id: string
          maintenance_message: string
          maintenance_mode: boolean
          max_platform_fee_ngn: number
          meta_webhooks_enabled: boolean
          min_platform_fee_ngn: number
          pause_ai_auto_replies: boolean
          pause_paystack_checkouts: boolean
          pause_social_publishing: boolean
          tiktok_webhooks_enabled: boolean
          updated_at: string
          updated_by: string | null
          version: number
          whatsapp_webhooks_enabled: boolean
        }
        ComputedFields: never
        Insert: {
          custom_fee_overrides?: NonNullable<Json>
          default_platform_fee_percent?: number
          disable_new_signups?: boolean
          id?: string
          maintenance_message?: string
          maintenance_mode?: boolean
          max_platform_fee_ngn?: number
          meta_webhooks_enabled?: boolean
          min_platform_fee_ngn?: number
          pause_ai_auto_replies?: boolean
          pause_paystack_checkouts?: boolean
          pause_social_publishing?: boolean
          tiktok_webhooks_enabled?: boolean
          updated_at?: string
          updated_by?: string | null
          version?: number
          whatsapp_webhooks_enabled?: boolean
        }
        Update: {
          custom_fee_overrides?: NonNullable<Json>
          default_platform_fee_percent?: number
          disable_new_signups?: boolean
          id?: string
          maintenance_message?: string
          maintenance_mode?: boolean
          max_platform_fee_ngn?: number
          meta_webhooks_enabled?: boolean
          min_platform_fee_ngn?: number
          pause_ai_auto_replies?: boolean
          pause_paystack_checkouts?: boolean
          pause_social_publishing?: boolean
          tiktok_webhooks_enabled?: boolean
          updated_at?: string
          updated_by?: string | null
          version?: number
          whatsapp_webhooks_enabled?: boolean
        }
        Relationships: []
      }
      platform_staff: {
        Row: {
          created_at: string
          email: string
          emergency_expires_at: string | null
          granted_by: string | null
          reason: string
          revoked_at: string | null
          role: string
          status: string
          suspended_at: string | null
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          email?: string
          emergency_expires_at?: string | null
          granted_by?: string | null
          reason?: string
          revoked_at?: string | null
          role: string
          status?: string
          suspended_at?: string | null
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          created_at?: string
          email?: string
          emergency_expires_at?: string | null
          granted_by?: string | null
          reason?: string
          revoked_at?: string | null
          role?: string
          status?: string
          suspended_at?: string | null
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: []
      }
      platform_staff_invites: {
        Row: {
          accepted_at: string | null
          accepted_by: string | null
          created_at: string
          email: string
          expires_at: string
          id: string
          invited_by: string
          reason: string
          revoked_at: string | null
          role: string
          token_hash: string
        }
        ComputedFields: never
        Insert: {
          accepted_at?: string | null
          accepted_by?: string | null
          created_at?: string
          email: string
          expires_at: string
          id?: string
          invited_by: string
          reason?: string
          revoked_at?: string | null
          role: string
          token_hash: string
        }
        Update: {
          accepted_at?: string | null
          accepted_by?: string | null
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          invited_by?: string
          reason?: string
          revoked_at?: string | null
          role?: string
          token_hash?: string
        }
        Relationships: []
      }
      platform_subscription_promos: {
        Row: {
          active: boolean
          code: string
          created_at: string
          discount_percent: number
          expires_at: string | null
          id: string
          max_uses: number | null
          updated_at: string
          used_count: number
          version: number
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          code: string
          created_at?: string
          discount_percent: number
          expires_at?: string | null
          id: string
          max_uses?: number | null
          updated_at?: string
          used_count?: number
          version?: number
        }
        Update: {
          active?: boolean
          code?: string
          created_at?: string
          discount_percent?: number
          expires_at?: string | null
          id?: string
          max_uses?: number | null
          updated_at?: string
          used_count?: number
          version?: number
        }
        Relationships: []
      }
      platform_topup_packs: {
        Row: {
          credits: number
          id: string
          label: string
          price_ngn: number
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          credits: number
          id: string
          label: string
          price_ngn: number
          updated_at?: string
          version?: number
        }
        Update: {
          credits?: number
          id?: string
          label?: string
          price_ngn?: number
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      products: {
        Row: {
          created_at: string
          description: string
          id: string
          name: string
          price: number
          updated_at: string
          user_id: string
          visible: boolean
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          description?: string
          id?: string
          name: string
          price?: number
          updated_at?: string
          user_id?: string
          visible?: boolean
        }
        Update: {
          created_at?: string
          description?: string
          id?: string
          name?: string
          price?: number
          updated_at?: string
          user_id?: string
          visible?: boolean
        }
        Relationships: []
      }
      profiles: {
        Row: {
          business_name: string
          business_type: string
          created_at: string
          full_name: string
          id: string
          phone: string
          site_about: string
          site_domain: string
          site_headline: string
          site_published: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          business_name?: string
          business_type?: string
          created_at?: string
          full_name?: string
          id: string
          phone?: string
          site_about?: string
          site_domain?: string
          site_headline?: string
          site_published?: boolean
          updated_at?: string
        }
        Update: {
          business_name?: string
          business_type?: string
          created_at?: string
          full_name?: string
          id?: string
          phone?: string
          site_about?: string
          site_domain?: string
          site_headline?: string
          site_published?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      provider_call_stats: {
        Row: {
          calls: number
          errors: number
          hour_start: string
          last_error_at: string | null
          last_error_status: number | null
          max_latency_ms: number
          provider: string
          total_latency_ms: number
        }
        ComputedFields: never
        Insert: {
          calls?: number
          errors?: number
          hour_start: string
          last_error_at?: string | null
          last_error_status?: number | null
          max_latency_ms?: number
          provider: string
          total_latency_ms?: number
        }
        Update: {
          calls?: number
          errors?: number
          hour_start?: string
          last_error_at?: string | null
          last_error_status?: number | null
          max_latency_ms?: number
          provider?: string
          total_latency_ms?: number
        }
        Relationships: []
      }
      rate_limit_blocks: {
        Row: {
          created_at: string
          hits: number
          id: number
          ip_address: string | null
          limit_value: number
          path: string | null
          policy: string
          scope: string
          subject: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          hits: number
          id?: never
          ip_address?: string | null
          limit_value: number
          path?: string | null
          policy: string
          scope: string
          subject: string
        }
        Update: {
          created_at?: string
          hits?: number
          id?: never
          ip_address?: string | null
          limit_value?: number
          path?: string | null
          policy?: string
          scope?: string
          subject?: string
        }
        Relationships: []
      }
      rate_limit_counters: {
        Row: {
          bucket_key: string
          expires_at: string
          hits: number
          window_start: string
        }
        ComputedFields: never
        Insert: {
          bucket_key: string
          expires_at: string
          hits?: number
          window_start: string
        }
        Update: {
          bucket_key?: string
          expires_at?: string
          hits?: number
          window_start?: string
        }
        Relationships: []
      }
      scheduler_customer_consents: {
        Row: {
          created_at: string
          customer_id: string
          evidence: string
          granted: boolean
          platform: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          customer_id: string
          evidence: string
          granted?: boolean
          platform: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          customer_id?: string
          evidence?: string
          granted?: boolean
          platform?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "scheduler_customer_consents_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      scheduler_heartbeat: {
        Row: {
          detail: Json | null
          id: string
          last_seen_at: string
        }
        ComputedFields: never
        Insert: {
          detail?: Json | null
          id: string
          last_seen_at?: string
        }
        Update: {
          detail?: Json | null
          id?: string
          last_seen_at?: string
        }
        Relationships: []
      }
      scheduler_job_history: {
        Row: {
          created_at: string
          detail: string | null
          id: string
          job_id: string
          revision: number
          status: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          detail?: string | null
          id?: string
          job_id: string
          revision: number
          status: string
          user_id: string
        }
        Update: {
          created_at?: string
          detail?: string | null
          id?: string
          job_id?: string
          revision?: number
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "scheduler_job_history_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "scheduler_jobs"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "scheduler_job_history_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      scheduler_jobs: {
        Row: {
          approved_at: string
          attempts: number
          created_at: string
          id: string
          kind: string
          last_error: string | null
          lease_token: string | null
          lease_until: string | null
          payload: NonNullable<Json>
          platform: string
          provider_id: string | null
          result: Json | null
          revision: number
          run_at: string
          source_id: string
          status: string
          timezone: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          approved_at?: string
          attempts?: number
          created_at?: string
          id?: string
          kind: string
          last_error?: string | null
          lease_token?: string | null
          lease_until?: string | null
          payload?: NonNullable<Json>
          platform: string
          provider_id?: string | null
          result?: Json | null
          revision?: number
          run_at: string
          source_id: string
          status?: string
          timezone?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          approved_at?: string
          attempts?: number
          created_at?: string
          id?: string
          kind?: string
          last_error?: string | null
          lease_token?: string | null
          lease_until?: string | null
          payload?: NonNullable<Json>
          platform?: string
          provider_id?: string | null
          result?: Json | null
          revision?: number
          run_at?: string
          source_id?: string
          status?: string
          timezone?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "scheduler_jobs_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      social_connections: {
        Row: {
          access_token: string | null
          account_id: string
          account_name: string
          created_at: string
          id: string
          platform: string
          refresh_token: string | null
          status: string
          token_expires_at: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          access_token?: string | null
          account_id?: string
          account_name?: string
          created_at?: string
          id?: string
          platform: string
          refresh_token?: string | null
          status?: string
          token_expires_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          access_token?: string | null
          account_id?: string
          account_name?: string
          created_at?: string
          id?: string
          platform?: string
          refresh_token?: string | null
          status?: string
          token_expires_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      storefront_abandoned_bags: {
        Row: {
          created_at: string
          customer_phone: string
          id: string
          payload: NonNullable<Json>
          phone_tail: string
          recovery_draft_id: string | null
          status: string
          storefront_slug: string | null
          total: number
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          customer_phone?: string
          id: string
          payload?: NonNullable<Json>
          phone_tail?: string
          recovery_draft_id?: string | null
          status?: string
          storefront_slug?: string | null
          total?: number
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          created_at?: string
          customer_phone?: string
          id?: string
          payload?: NonNullable<Json>
          phone_tail?: string
          recovery_draft_id?: string | null
          status?: string
          storefront_slug?: string | null
          total?: number
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "storefront_abandoned_bags_storefront_slug_fkey"
            columns: ["storefront_slug"]
            isOneToOne: false
            referencedRelation: "tenant_storefronts"
            referencedColumns: ["slug"]
          },
          {
            foreignKeyName: "storefront_abandoned_bags_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      storefront_analytics_daily: {
        Row: {
          add_to_bags: number
          checkout_starts: number
          day_key: string
          id: string
          product_views: number
          purchases: number
          revenue: number
          store_views: number
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          add_to_bags?: number
          checkout_starts?: number
          day_key: string
          id: string
          product_views?: number
          purchases?: number
          revenue?: number
          store_views?: number
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          add_to_bags?: number
          checkout_starts?: number
          day_key?: string
          id?: string
          product_views?: number
          purchases?: number
          revenue?: number
          store_views?: number
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "storefront_analytics_daily_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      storefront_analytics_totals: {
        Row: {
          add_to_bags: number
          checkout_starts: number
          product_view_counts: NonNullable<Json>
          product_views: number
          purchases: number
          revenue: number
          store_views: number
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          add_to_bags?: number
          checkout_starts?: number
          product_view_counts?: NonNullable<Json>
          product_views?: number
          purchases?: number
          revenue?: number
          store_views?: number
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          add_to_bags?: number
          checkout_starts?: number
          product_view_counts?: NonNullable<Json>
          product_views?: number
          purchases?: number
          revenue?: number
          store_views?: number
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "storefront_analytics_totals_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      storefront_coupons: {
        Row: {
          active: boolean
          code: string
          created_at: string
          discount_type: string
          discount_value: number
          expires_at: string | null
          id: string
          max_uses: number | null
          min_order_amount: number
          payload: NonNullable<Json>
          storefront_slug: string
          updated_at: string
          used_count: number
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          code: string
          created_at?: string
          discount_type?: string
          discount_value?: number
          expires_at?: string | null
          id: string
          max_uses?: number | null
          min_order_amount?: number
          payload?: NonNullable<Json>
          storefront_slug: string
          updated_at?: string
          used_count?: number
          user_id: string
          version?: number
        }
        Update: {
          active?: boolean
          code?: string
          created_at?: string
          discount_type?: string
          discount_value?: number
          expires_at?: string | null
          id?: string
          max_uses?: number | null
          min_order_amount?: number
          payload?: NonNullable<Json>
          storefront_slug?: string
          updated_at?: string
          used_count?: number
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "storefront_coupons_storefront_slug_fkey"
            columns: ["storefront_slug"]
            isOneToOne: false
            referencedRelation: "tenant_storefronts"
            referencedColumns: ["slug"]
          },
          {
            foreignKeyName: "storefront_coupons_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      storefront_governance: {
        Row: {
          custom_domain_note: string
          custom_domain_status: string
          freeze_reason: string
          frozen: boolean
          slug: string
          trust_approved: boolean | null
          updated_at: string
          updated_by: string | null
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          custom_domain_note?: string
          custom_domain_status?: string
          freeze_reason?: string
          frozen?: boolean
          slug: string
          trust_approved?: boolean | null
          updated_at?: string
          updated_by?: string | null
          user_id: string
          version?: number
        }
        Update: {
          custom_domain_note?: string
          custom_domain_status?: string
          freeze_reason?: string
          frozen?: boolean
          slug?: string
          trust_approved?: boolean | null
          updated_at?: string
          updated_by?: string | null
          user_id?: string
          version?: number
        }
        Relationships: []
      }
      storefront_pending_inquiries: {
        Row: {
          acked: boolean
          channel: string
          created_at: string
          customer_name: string
          customer_phone: string
          id: string
          message: string
          payload: NonNullable<Json>
          storefront_slug: string | null
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          acked?: boolean
          channel?: string
          created_at?: string
          customer_name?: string
          customer_phone?: string
          id: string
          message?: string
          payload?: NonNullable<Json>
          storefront_slug?: string | null
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          acked?: boolean
          channel?: string
          created_at?: string
          customer_name?: string
          customer_phone?: string
          id?: string
          message?: string
          payload?: NonNullable<Json>
          storefront_slug?: string | null
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "storefront_pending_inquiries_storefront_slug_fkey"
            columns: ["storefront_slug"]
            isOneToOne: false
            referencedRelation: "tenant_storefronts"
            referencedColumns: ["slug"]
          },
          {
            foreignKeyName: "storefront_pending_inquiries_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      storefront_pending_orders: {
        Row: {
          acked: boolean
          created_at: string
          customer_email: string
          customer_name: string
          customer_phone: string
          id: string
          order_number: number
          payload: NonNullable<Json>
          payment_method: string
          payment_reference: string | null
          payment_status: string
          status: string
          storefront_slug: string | null
          total: number
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          acked?: boolean
          created_at?: string
          customer_email?: string
          customer_name?: string
          customer_phone?: string
          id: string
          order_number: number
          payload?: NonNullable<Json>
          payment_method?: string
          payment_reference?: string | null
          payment_status?: string
          status?: string
          storefront_slug?: string | null
          total?: number
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          acked?: boolean
          created_at?: string
          customer_email?: string
          customer_name?: string
          customer_phone?: string
          id?: string
          order_number?: number
          payload?: NonNullable<Json>
          payment_method?: string
          payment_reference?: string | null
          payment_status?: string
          status?: string
          storefront_slug?: string | null
          total?: number
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "storefront_pending_orders_storefront_slug_fkey"
            columns: ["storefront_slug"]
            isOneToOne: false
            referencedRelation: "tenant_storefronts"
            referencedColumns: ["slug"]
          },
          {
            foreignKeyName: "storefront_pending_orders_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_catalog_meta: {
        Row: {
          import_logs: NonNullable<Json>
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          import_logs?: NonNullable<Json>
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          import_logs?: NonNullable<Json>
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_catalog_meta_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_catalog_products: {
        Row: {
          category: string
          created_at: string
          id: string
          name: string
          payload: NonNullable<Json>
          price: number
          product_id: string
          sku: string | null
          stock_qty: number | null
          updated_at: string
          user_id: string
          version: number
          visible: boolean
        }
        ComputedFields: never
        Insert: {
          category?: string
          created_at?: string
          id: string
          name?: string
          payload?: NonNullable<Json>
          price?: number
          product_id: string
          sku?: string | null
          stock_qty?: number | null
          updated_at?: string
          user_id: string
          version?: number
          visible?: boolean
        }
        Update: {
          category?: string
          created_at?: string
          id?: string
          name?: string
          payload?: NonNullable<Json>
          price?: number
          product_id?: string
          sku?: string | null
          stock_qty?: number | null
          updated_at?: string
          user_id?: string
          version?: number
          visible?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "tenant_catalog_products_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_channel_configs: {
        Row: {
          account_id: string
          account_name: string
          app_id: string | null
          auth_provider: string | null
          business_id: string | null
          capabilities_snapshot: Json | null
          coexistence_mode: boolean
          config_id: string | null
          connected: boolean
          connection_history: NonNullable<Json>
          connection_mode: string | null
          created_at: string
          encrypted_access_token: string | null
          encrypted_app_secret: string | null
          encrypted_refresh_token: string | null
          granted_scopes: NonNullable<Json>
          handle: string
          id: string
          last_health_check: Json | null
          last_token_refresh_at: string | null
          linked_page_id: string | null
          linked_page_name: string | null
          meta_user_id: string | null
          metadata: NonNullable<Json>
          platform: string
          token_expires_at: string | null
          token_ref: string | null
          token_type: string | null
          updated_at: string
          user_id: string
          verify_token: string | null
          version: number
          waba_id: string | null
        }
        ComputedFields: never
        Insert: {
          account_id?: string
          account_name?: string
          app_id?: string | null
          auth_provider?: string | null
          business_id?: string | null
          capabilities_snapshot?: Json | null
          coexistence_mode?: boolean
          config_id?: string | null
          connected?: boolean
          connection_history?: NonNullable<Json>
          connection_mode?: string | null
          created_at?: string
          encrypted_access_token?: string | null
          encrypted_app_secret?: string | null
          encrypted_refresh_token?: string | null
          granted_scopes?: NonNullable<Json>
          handle?: string
          id: string
          last_health_check?: Json | null
          last_token_refresh_at?: string | null
          linked_page_id?: string | null
          linked_page_name?: string | null
          meta_user_id?: string | null
          metadata?: NonNullable<Json>
          platform: string
          token_expires_at?: string | null
          token_ref?: string | null
          token_type?: string | null
          updated_at?: string
          user_id: string
          verify_token?: string | null
          version?: number
          waba_id?: string | null
        }
        Update: {
          account_id?: string
          account_name?: string
          app_id?: string | null
          auth_provider?: string | null
          business_id?: string | null
          capabilities_snapshot?: Json | null
          coexistence_mode?: boolean
          config_id?: string | null
          connected?: boolean
          connection_history?: NonNullable<Json>
          connection_mode?: string | null
          created_at?: string
          encrypted_access_token?: string | null
          encrypted_app_secret?: string | null
          encrypted_refresh_token?: string | null
          granted_scopes?: NonNullable<Json>
          handle?: string
          id?: string
          last_health_check?: Json | null
          last_token_refresh_at?: string | null
          linked_page_id?: string | null
          linked_page_name?: string | null
          meta_user_id?: string | null
          metadata?: NonNullable<Json>
          platform?: string
          token_expires_at?: string | null
          token_ref?: string | null
          token_type?: string | null
          updated_at?: string
          user_id?: string
          verify_token?: string | null
          version?: number
          waba_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tenant_channel_configs_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_customer_profiles: {
        Row: {
          channel: string
          created_at: string
          display_name: string
          email: string
          id: string
          payload: NonNullable<Json>
          phone: string
          profile_key: string
          tags: NonNullable<Json>
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          channel?: string
          created_at?: string
          display_name?: string
          email?: string
          id: string
          payload?: NonNullable<Json>
          phone?: string
          profile_key: string
          tags?: NonNullable<Json>
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          channel?: string
          created_at?: string
          display_name?: string
          email?: string
          id?: string
          payload?: NonNullable<Json>
          phone?: string
          profile_key?: string
          tags?: NonNullable<Json>
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_customer_profiles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_external_contacts: {
        Row: {
          asset_id: string
          contact_key: string
          conversation_id: string | null
          display_name: string
          external_id: string
          first_seen_at: string
          handle: string | null
          id: string
          last_seen_at: string
          phone: string | null
          provider: string
          provider_scoped_id: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          asset_id?: string
          contact_key: string
          conversation_id?: string | null
          display_name?: string
          external_id: string
          first_seen_at?: string
          handle?: string | null
          id: string
          last_seen_at?: string
          phone?: string | null
          provider?: string
          provider_scoped_id?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          asset_id?: string
          contact_key?: string
          conversation_id?: string | null
          display_name?: string
          external_id?: string
          first_seen_at?: string
          handle?: string | null
          id?: string
          last_seen_at?: string
          phone?: string | null
          provider?: string
          provider_scoped_id?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_external_contacts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_followup_drafts: {
        Row: {
          draft_id: string
          id: string
          payload: NonNullable<Json>
          scheduled_for: string | null
          status: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          draft_id: string
          id: string
          payload?: NonNullable<Json>
          scheduled_for?: string | null
          status?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          draft_id?: string
          id?: string
          payload?: NonNullable<Json>
          scheduled_for?: string | null
          status?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_followup_drafts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_followup_policies: {
        Row: {
          policy: NonNullable<Json>
          samples_seeded: boolean
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          policy?: NonNullable<Json>
          samples_seeded?: boolean
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          policy?: NonNullable<Json>
          samples_seeded?: boolean
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_followup_policies_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_followup_rules: {
        Row: {
          enabled: boolean
          id: string
          name: string
          payload: NonNullable<Json>
          rule_id: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          enabled?: boolean
          id: string
          name?: string
          payload?: NonNullable<Json>
          rule_id: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          enabled?: boolean
          id?: string
          name?: string
          payload?: NonNullable<Json>
          rule_id?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_followup_rules_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_inbox_quick_replies: {
        Row: {
          body: string
          id: string
          payload: NonNullable<Json>
          reply_id: string
          shortcut: string
          title: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          body?: string
          id: string
          payload?: NonNullable<Json>
          reply_id: string
          shortcut?: string
          title?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          body?: string
          id?: string
          payload?: NonNullable<Json>
          reply_id?: string
          shortcut?: string
          title?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_inbox_quick_replies_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_inbox_staff: {
        Row: {
          id: string
          name: string
          payload: NonNullable<Json>
          role: string
          staff_id: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          id: string
          name?: string
          payload?: NonNullable<Json>
          role?: string
          staff_id: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          id?: string
          name?: string
          payload?: NonNullable<Json>
          role?: string
          staff_id?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_inbox_staff_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_inbox_suggested_replies: {
        Row: {
          conversation_id: string
          id: string
          payload: NonNullable<Json>
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          conversation_id: string
          id: string
          payload?: NonNullable<Json>
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          conversation_id?: string
          id?: string
          payload?: NonNullable<Json>
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_inbox_suggested_replies_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_inbox_threads: {
        Row: {
          asset_id: string | null
          assigned_staff_id: string | null
          conversation_id: string
          customer_identity_id: string | null
          id: string
          internal_note: string
          payload: NonNullable<Json>
          provider: string | null
          provider_scoped_id: string | null
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          asset_id?: string | null
          assigned_staff_id?: string | null
          conversation_id: string
          customer_identity_id?: string | null
          id: string
          internal_note?: string
          payload?: NonNullable<Json>
          provider?: string | null
          provider_scoped_id?: string | null
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          asset_id?: string | null
          assigned_staff_id?: string | null
          conversation_id?: string
          customer_identity_id?: string | null
          id?: string
          internal_note?: string
          payload?: NonNullable<Json>
          provider?: string | null
          provider_scoped_id?: string | null
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_inbox_threads_customer_identity_id_fkey"
            columns: ["customer_identity_id"]
            isOneToOne: false
            referencedRelation: "tenant_external_contacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tenant_inbox_threads_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_insights_snapshots: {
        Row: {
          last_ai_brief: Json | null
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          last_ai_brief?: Json | null
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          last_ai_brief?: Json | null
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_insights_snapshots_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_media_assets: {
        Row: {
          created_at: string
          id: string
          kind: string
          mime_type: string
          scope: string
          size_bytes: number
          storage_bucket: string
          storage_key: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id: string
          kind?: string
          mime_type: string
          scope: string
          size_bytes: number
          storage_bucket?: string
          storage_key: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
          mime_type?: string
          scope?: string
          size_bytes?: number
          storage_bucket?: string
          storage_key?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_media_assets_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_order_records: {
        Row: {
          channel: string
          created_at: string
          customer_name: string
          customer_phone: string
          id: string
          order_key: string
          order_number: number | null
          payload: NonNullable<Json>
          payment_reference: string | null
          payment_status: string
          status: string
          total: number
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          channel?: string
          created_at?: string
          customer_name?: string
          customer_phone?: string
          id: string
          order_key: string
          order_number?: number | null
          payload?: NonNullable<Json>
          payment_reference?: string | null
          payment_status?: string
          status?: string
          total?: number
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          channel?: string
          created_at?: string
          customer_name?: string
          customer_phone?: string
          id?: string
          order_key?: string
          order_number?: number | null
          payload?: NonNullable<Json>
          payment_reference?: string | null
          payment_status?: string
          status?: string
          total?: number
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_order_records_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_payment_transactions: {
        Row: {
          amount_gross: number
          created_at: string
          currency: string
          customer_name: string
          customer_phone: string
          document_key: string | null
          id: string
          merchant_net: number
          order_number: number | null
          payload: NonNullable<Json>
          platform_fee: number
          provider: string
          reference: string | null
          settlement_status: string
          status: string
          tx_key: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          amount_gross?: number
          created_at?: string
          currency?: string
          customer_name?: string
          customer_phone?: string
          document_key?: string | null
          id: string
          merchant_net?: number
          order_number?: number | null
          payload?: NonNullable<Json>
          platform_fee?: number
          provider?: string
          reference?: string | null
          settlement_status?: string
          status?: string
          tx_key: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          amount_gross?: number
          created_at?: string
          currency?: string
          customer_name?: string
          customer_phone?: string
          document_key?: string | null
          id?: string
          merchant_net?: number
          order_number?: number | null
          payload?: NonNullable<Json>
          platform_fee?: number
          provider?: string
          reference?: string | null
          settlement_status?: string
          status?: string
          tx_key?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_payment_transactions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_settings: {
        Row: {
          billing: NonNullable<Json>
          business_profile: NonNullable<Json>
          created_at: string
          credits_balance: number
          notifications: NonNullable<Json>
          payload: NonNullable<Json>
          payout: NonNullable<Json>
          plan_id: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          billing?: NonNullable<Json>
          business_profile?: NonNullable<Json>
          created_at?: string
          credits_balance?: number
          notifications?: NonNullable<Json>
          payload?: NonNullable<Json>
          payout?: NonNullable<Json>
          plan_id?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          billing?: NonNullable<Json>
          business_profile?: NonNullable<Json>
          created_at?: string
          credits_balance?: number
          notifications?: NonNullable<Json>
          payload?: NonNullable<Json>
          payout?: NonNullable<Json>
          plan_id?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_settings_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_social_content_meta: {
        Row: {
          last_synced_at: string | null
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          last_synced_at?: string | null
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          last_synced_at?: string | null
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_social_content_meta_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_social_content_posts: {
        Row: {
          created_at: string
          id: string
          kind: string
          payload: NonNullable<Json>
          post_id: string
          status: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id: string
          kind?: string
          payload?: NonNullable<Json>
          post_id: string
          status?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
          payload?: NonNullable<Json>
          post_id?: string
          status?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_social_content_posts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_social_leads: {
        Row: {
          author_name: string
          comment_id: string
          created_at: string
          id: string
          lead_id: string
          payload: NonNullable<Json>
          platform: string
          post_id: string
          status: string
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          author_name?: string
          comment_id: string
          created_at?: string
          id: string
          lead_id: string
          payload?: NonNullable<Json>
          platform: string
          post_id?: string
          status?: string
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          author_name?: string
          comment_id?: string
          created_at?: string
          id?: string
          lead_id?: string
          payload?: NonNullable<Json>
          platform?: string
          post_id?: string
          status?: string
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_social_leads_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_social_leads_meta: {
        Row: {
          suppressed_noise_count: number
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          suppressed_noise_count?: number
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          suppressed_noise_count?: number
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "tenant_social_leads_meta_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_storefronts: {
        Row: {
          bank_transfer_enabled: boolean
          banner_url: string | null
          business_name: string
          category: string
          city: string
          created_at: string
          currency: string
          custom_domain: string | null
          delivery_fee: number
          description: string
          free_delivery_over: number | null
          logo_url: string | null
          paystack_enabled: boolean
          pixels: NonNullable<Json>
          published: boolean
          slug: string
          snapshot: NonNullable<Json>
          tagline: string
          theme: NonNullable<Json>
          trust: NonNullable<Json>
          updated_at: string
          user_id: string
          version: number
          whatsapp_phone: string
        }
        ComputedFields: never
        Insert: {
          bank_transfer_enabled?: boolean
          banner_url?: string | null
          business_name?: string
          category?: string
          city?: string
          created_at?: string
          currency?: string
          custom_domain?: string | null
          delivery_fee?: number
          description?: string
          free_delivery_over?: number | null
          logo_url?: string | null
          paystack_enabled?: boolean
          pixels?: NonNullable<Json>
          published?: boolean
          slug: string
          snapshot?: NonNullable<Json>
          tagline?: string
          theme?: NonNullable<Json>
          trust?: NonNullable<Json>
          updated_at?: string
          user_id: string
          version?: number
          whatsapp_phone?: string
        }
        Update: {
          bank_transfer_enabled?: boolean
          banner_url?: string | null
          business_name?: string
          category?: string
          city?: string
          created_at?: string
          currency?: string
          custom_domain?: string | null
          delivery_fee?: number
          description?: string
          free_delivery_over?: number | null
          logo_url?: string | null
          paystack_enabled?: boolean
          pixels?: NonNullable<Json>
          published?: boolean
          slug?: string
          snapshot?: NonNullable<Json>
          tagline?: string
          theme?: NonNullable<Json>
          trust?: NonNullable<Json>
          updated_at?: string
          user_id?: string
          version?: number
          whatsapp_phone?: string
        }
        Relationships: [
          {
            foreignKeyName: "tenant_storefronts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      tenant_workspaces: {
        Row: {
          domain: string
          payload: NonNullable<Json>
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          domain: string
          payload?: NonNullable<Json>
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          domain?: string
          payload?: NonNullable<Json>
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: []
      }
      user_roles: {
        Row: {
          created_at: string
          id: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          role: Database["public"]["Enums"]["app_role"]
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          role?: Database["public"]["Enums"]["app_role"]
          user_id?: string
        }
        Relationships: []
      }
      webhook_dead_letters: {
        Row: {
          asset_id: string
          attempts: number
          conversation_key: string
          dead_lettered_at: string
          encrypted_payload: string | null
          endpoint: string
          event_kind: string
          id: string
          idempotency_key: string
          job_id: string
          last_error: string
          max_attempts: number
          payload_summary: string
          provider: string
          raw_expires_at: string
          raw_purged_at: string | null
          receipt_id: string | null
          replay_count: number
          replayed_at: string | null
          replayed_by: string | null
          resolution_note: string | null
          resolved_at: string | null
          tenant_slug: string
          tenant_user_id: string
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          asset_id?: string
          attempts?: number
          conversation_key?: string
          dead_lettered_at?: string
          encrypted_payload?: string | null
          endpoint: string
          event_kind?: string
          id: string
          idempotency_key: string
          job_id: string
          last_error?: string
          max_attempts?: number
          payload_summary?: string
          provider?: string
          raw_expires_at?: string
          raw_purged_at?: string | null
          receipt_id?: string | null
          replay_count?: number
          replayed_at?: string | null
          replayed_by?: string | null
          resolution_note?: string | null
          resolved_at?: string | null
          tenant_slug?: string
          tenant_user_id: string
          updated_at?: string
          version?: number
        }
        Update: {
          asset_id?: string
          attempts?: number
          conversation_key?: string
          dead_lettered_at?: string
          encrypted_payload?: string | null
          endpoint?: string
          event_kind?: string
          id?: string
          idempotency_key?: string
          job_id?: string
          last_error?: string
          max_attempts?: number
          payload_summary?: string
          provider?: string
          raw_expires_at?: string
          raw_purged_at?: string | null
          receipt_id?: string | null
          replay_count?: number
          replayed_at?: string | null
          replayed_by?: string | null
          resolution_note?: string | null
          resolved_at?: string | null
          tenant_slug?: string
          tenant_user_id?: string
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "webhook_dead_letters_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: true
            referencedRelation: "webhook_queue_jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      webhook_events: {
        Row: {
          created_at: string
          error_message: string | null
          event_type: string
          http_status: number
          id: string
          last_replayed_at: string | null
          payload_summary: string
          provider: string
          raw_payload: string
          receipt_id: string | null
          replay_count: number
          signature_verified: boolean
          status: string
          tenant_slug: string | null
          tenant_user_id: string | null
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          error_message?: string | null
          event_type: string
          http_status?: number
          id: string
          last_replayed_at?: string | null
          payload_summary?: string
          provider: string
          raw_payload?: string
          receipt_id?: string | null
          replay_count?: number
          signature_verified?: boolean
          status: string
          tenant_slug?: string | null
          tenant_user_id?: string | null
          updated_at?: string
          version?: number
        }
        Update: {
          created_at?: string
          error_message?: string | null
          event_type?: string
          http_status?: number
          id?: string
          last_replayed_at?: string | null
          payload_summary?: string
          provider?: string
          raw_payload?: string
          receipt_id?: string | null
          replay_count?: number
          signature_verified?: boolean
          status?: string
          tenant_slug?: string | null
          tenant_user_id?: string | null
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      webhook_idempotency_keys: {
        Row: {
          created_at: string
          endpoint: string
          expires_at: string
          idempotency_key: string
          job_id: string | null
          tenant_user_id: string
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          endpoint: string
          expires_at: string
          idempotency_key: string
          job_id?: string | null
          tenant_user_id: string
          updated_at?: string
          version?: number
        }
        Update: {
          created_at?: string
          endpoint?: string
          expires_at?: string
          idempotency_key?: string
          job_id?: string | null
          tenant_user_id?: string
          updated_at?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "webhook_idempotency_keys_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "webhook_queue_jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      webhook_inbox_receipts: {
        Row: {
          app_id: string
          endpoint: string
          id: string
          items_duplicated: number
          items_enqueued: number
          items_ignored: number
          items_received: number
          provider: string
          raw_payload_sha256: string
          received_at: string
          signature_verified: boolean
          tenant_slug: string
          tenant_user_id: string
          updated_at: string
          verified_secret_source: string
          version: number
          worker_id: string
        }
        ComputedFields: never
        Insert: {
          app_id?: string
          endpoint: string
          id: string
          items_duplicated?: number
          items_enqueued?: number
          items_ignored?: number
          items_received?: number
          provider?: string
          raw_payload_sha256: string
          received_at?: string
          signature_verified?: boolean
          tenant_slug?: string
          tenant_user_id?: string
          updated_at?: string
          verified_secret_source?: string
          version?: number
          worker_id?: string
        }
        Update: {
          app_id?: string
          endpoint?: string
          id?: string
          items_duplicated?: number
          items_enqueued?: number
          items_ignored?: number
          items_received?: number
          provider?: string
          raw_payload_sha256?: string
          received_at?: string
          signature_verified?: boolean
          tenant_slug?: string
          tenant_user_id?: string
          updated_at?: string
          verified_secret_source?: string
          version?: number
          worker_id?: string
        }
        Relationships: []
      }
      webhook_job_attempts: {
        Row: {
          attempt_number: number
          error_message: string | null
          finished_at: string | null
          id: string
          job_id: string
          latency_ms: number | null
          lease_token: string
          next_attempt_at: string | null
          started_at: string
          status: string
          updated_at: string
          version: number
          worker_id: string
        }
        ComputedFields: never
        Insert: {
          attempt_number: number
          error_message?: string | null
          finished_at?: string | null
          id: string
          job_id: string
          latency_ms?: number | null
          lease_token?: string
          next_attempt_at?: string | null
          started_at?: string
          status?: string
          updated_at?: string
          version?: number
          worker_id?: string
        }
        Update: {
          attempt_number?: number
          error_message?: string | null
          finished_at?: string | null
          id?: string
          job_id?: string
          latency_ms?: number | null
          lease_token?: string
          next_attempt_at?: string | null
          started_at?: string
          status?: string
          updated_at?: string
          version?: number
          worker_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "webhook_job_attempts_job_id_fkey"
            columns: ["job_id"]
            isOneToOne: false
            referencedRelation: "webhook_queue_jobs"
            referencedColumns: ["id"]
          },
        ]
      }
      webhook_queue_jobs: {
        Row: {
          app_id: string
          asset_id: string
          attempts: number
          completed_at: string | null
          conversation_key: string
          created_at: string
          dead_lettered_at: string | null
          encrypted_payload: string | null
          endpoint: string
          event_kind: string
          field: string
          id: string
          idempotency_key: string
          last_error: string | null
          last_replayed_at: string | null
          last_replayed_by: string | null
          latency_ms: number | null
          lease_token: string | null
          locked_by: string | null
          locked_until: string | null
          max_attempts: number
          next_attempt_at: string
          payload: NonNullable<Json>
          payload_summary: string
          processing_started_at: string | null
          provider: string
          raw_expires_at: string
          raw_payload_sha256: string
          raw_purged_at: string | null
          receipt_id: string | null
          replay_count: number
          sequence_no: number
          signature_verified: boolean
          status: string
          tenant_slug: string
          tenant_user_id: string
          updated_at: string
          verified_secret_source: string
          version: number
        }
        ComputedFields: never
        Insert: {
          app_id?: string
          asset_id?: string
          attempts?: number
          completed_at?: string | null
          conversation_key?: string
          created_at?: string
          dead_lettered_at?: string | null
          encrypted_payload?: string | null
          endpoint: string
          event_kind?: string
          field?: string
          id: string
          idempotency_key: string
          last_error?: string | null
          last_replayed_at?: string | null
          last_replayed_by?: string | null
          latency_ms?: number | null
          lease_token?: string | null
          locked_by?: string | null
          locked_until?: string | null
          max_attempts?: number
          next_attempt_at?: string
          payload?: NonNullable<Json>
          payload_summary?: string
          processing_started_at?: string | null
          provider?: string
          raw_expires_at?: string
          raw_payload_sha256?: string
          raw_purged_at?: string | null
          receipt_id?: string | null
          replay_count?: number
          sequence_no?: number
          signature_verified?: boolean
          status?: string
          tenant_slug?: string
          tenant_user_id: string
          updated_at?: string
          verified_secret_source?: string
          version?: number
        }
        Update: {
          app_id?: string
          asset_id?: string
          attempts?: number
          completed_at?: string | null
          conversation_key?: string
          created_at?: string
          dead_lettered_at?: string | null
          encrypted_payload?: string | null
          endpoint?: string
          event_kind?: string
          field?: string
          id?: string
          idempotency_key?: string
          last_error?: string | null
          last_replayed_at?: string | null
          last_replayed_by?: string | null
          latency_ms?: number | null
          lease_token?: string | null
          locked_by?: string | null
          locked_until?: string | null
          max_attempts?: number
          next_attempt_at?: string
          payload?: NonNullable<Json>
          payload_summary?: string
          processing_started_at?: string | null
          provider?: string
          raw_expires_at?: string
          raw_payload_sha256?: string
          raw_purged_at?: string | null
          receipt_id?: string | null
          replay_count?: number
          sequence_no?: number
          signature_verified?: boolean
          status?: string
          tenant_slug?: string
          tenant_user_id?: string
          updated_at?: string
          verified_secret_source?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "webhook_queue_jobs_receipt_id_fkey"
            columns: ["receipt_id"]
            isOneToOne: false
            referencedRelation: "webhook_inbox_receipts"
            referencedColumns: ["id"]
          },
        ]
      }
      webhook_reliability_alerts: {
        Row: {
          code: string
          endpoint: string | null
          first_seen_at: string
          id: string
          last_seen_at: string
          message: string
          occurrence_count: number
          resolved_at: string | null
          severity: string
          updated_at: string
          version: number
        }
        ComputedFields: never
        Insert: {
          code: string
          endpoint?: string | null
          first_seen_at?: string
          id: string
          last_seen_at?: string
          message?: string
          occurrence_count?: number
          resolved_at?: string | null
          severity?: string
          updated_at?: string
          version?: number
        }
        Update: {
          code?: string
          endpoint?: string | null
          first_seen_at?: string
          id?: string
          last_seen_at?: string
          message?: string
          occurrence_count?: number
          resolved_at?: string | null
          severity?: string
          updated_at?: string
          version?: number
        }
        Relationships: []
      }
      webhook_reliability_counters: {
        Row: {
          completed_total: number
          crash_recovered_total: number
          dlq_moved_total: number
          duplicate_total: number
          enqueued_total: number
          last_purge_at: string | null
          latency_samples_ms: NonNullable<Json>
          purged_payloads_total: number
          received_total: number
          rejects_by_reason: NonNullable<Json>
          replayed_total: number
          retry_total: number
          scope: string
          unauthorized_ignored_total: number
          updated_at: string
          verified_total: number
          version: number
        }
        ComputedFields: never
        Insert: {
          completed_total?: number
          crash_recovered_total?: number
          dlq_moved_total?: number
          duplicate_total?: number
          enqueued_total?: number
          last_purge_at?: string | null
          latency_samples_ms?: NonNullable<Json>
          purged_payloads_total?: number
          received_total?: number
          rejects_by_reason?: NonNullable<Json>
          replayed_total?: number
          retry_total?: number
          scope?: string
          unauthorized_ignored_total?: number
          updated_at?: string
          verified_total?: number
          version?: number
        }
        Update: {
          completed_total?: number
          crash_recovered_total?: number
          dlq_moved_total?: number
          duplicate_total?: number
          enqueued_total?: number
          last_purge_at?: string | null
          latency_samples_ms?: NonNullable<Json>
          purged_payloads_total?: number
          received_total?: number
          rejects_by_reason?: NonNullable<Json>
          replayed_total?: number
          retry_total?: number
          scope?: string
          unauthorized_ignored_total?: number
          updated_at?: string
          verified_total?: number
          version?: number
        }
        Relationships: []
      }
      workspace_controls: {
        Row: {
          admin_notes: string
          bonus_ad_days: number
          created_at: string
          plan: string
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          admin_notes?: string
          bonus_ad_days?: number
          created_at?: string
          plan?: string
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          admin_notes?: string
          bonus_ad_days?: number
          created_at?: string
          plan?: string
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_controls_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      admin_list_users: {
        Args: Record<PropertyKey, never>
        Returns: {
          created_at: string
          email: string
          id: string
          last_sign_in_at: string
        }[]
      }
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"]
          _user_id: string
        }
        Returns: boolean
      }
      selliboo_abort_checkout: {
        Args: { p_order_id: string; p_user_id: string }
        Returns: undefined
      }
      selliboo_activate_merchant_payout_account: {
        Args: {
          p_account_name: string
          p_account_number_masked: string
          p_actor_user_id: string
          p_bank_code: string
          p_bank_name: string
          p_business_name: string
          p_currency: string
          p_remote_evidence: Json
          p_step_up_verified_at: string
          p_subaccount_code: string
          p_user_id: string
        }
        Returns: Json
      }
      selliboo_apply_refund_provider_event: {
        Args: {
          p_amount: number
          p_failure: string
          p_provider_refund_id: string
          p_status: string
          p_transaction_reference: string
        }
        Returns: Json
      }
      selliboo_auth_aal: { Args: Record<PropertyKey, never>; Returns: string }
      selliboo_claim_scheduler_job: {
        Args: { p_id: string; p_revision: number }
        Returns: {
          approved_at: string
          attempts: number
          created_at: string
          id: string
          kind: string
          last_error: string | null
          lease_token: string | null
          lease_until: string | null
          payload: NonNullable<Json>
          platform: string
          provider_id: string | null
          result: Json | null
          revision: number
          run_at: string
          source_id: string
          status: string
          timezone: string
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "scheduler_jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      selliboo_consume_oauth_session: {
        Args: {
          p_channel: string
          p_nonce: string
          p_state_digest: string
          p_user_id: string
        }
        Returns: {
          encrypted_pkce_verifier: string
        }[]
      }
      selliboo_edit_scheduler_job: {
        Args: {
          p_action: string
          p_id: string
          p_revision: number
          p_run_at?: string
          p_user: string
        }
        Returns: {
          approved_at: string
          attempts: number
          created_at: string
          id: string
          kind: string
          last_error: string | null
          lease_token: string | null
          lease_until: string | null
          payload: NonNullable<Json>
          platform: string
          provider_id: string | null
          result: Json | null
          revision: number
          run_at: string
          source_id: string
          status: string
          timezone: string
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "scheduler_jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      selliboo_expire_inventory_reservations: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      selliboo_finish_inventory: {
        Args: { p_order_id: string; p_outcome: string; p_user_id: string }
        Returns: undefined
      }
      selliboo_finish_scheduler_job: {
        Args: {
          p_error: string
          p_id: string
          p_lease: string
          p_provider_id: string
          p_result: Json
          p_status: string
        }
        Returns: {
          approved_at: string
          attempts: number
          created_at: string
          id: string
          kind: string
          last_error: string | null
          lease_token: string | null
          lease_until: string | null
          payload: NonNullable<Json>
          platform: string
          provider_id: string | null
          result: Json | null
          revision: number
          run_at: string
          source_id: string
          status: string
          timezone: string
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "scheduler_jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      selliboo_is_aal2: { Args: Record<PropertyKey, never>; Returns: boolean }
      selliboo_is_admin: { Args: Record<PropertyKey, never>; Returns: boolean }
      selliboo_next_order_number: {
        Args: { p_user_id?: string }
        Returns: number
      }
      selliboo_rate_limit_cleanup: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      selliboo_rate_limit_hit: {
        Args: {
          p_cost?: number
          p_key: string
          p_limit: number
          p_window_seconds: number
        }
        Returns: {
          allowed: boolean
          hits: number
          reset_at: string
        }[]
      }
      selliboo_record_provider_call: {
        Args: {
          p_latency_ms: number
          p_ok: boolean
          p_provider: string
          p_status: number
        }
        Returns: undefined
      }
      selliboo_record_refund_submission: {
        Args: {
          p_failure: string
          p_provider_refund_id: string
          p_refund_id: string
          p_result: string
        }
        Returns: Json
      }
      selliboo_reserve_refund: {
        Args: {
          p_amount: number
          p_idempotency_key: string
          p_payment_key: string
          p_reason: string
          p_user_id: string
        }
        Returns: Json
      }
      selliboo_schema_catalog: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      selliboo_set_staff_status: {
        Args: {
          p_actor: string
          p_reason: string
          p_role: string
          p_status: string
          p_target: string
        }
        Returns: Json
      }
      selliboo_tx_adjust_credit_ledger: {
        Args: {
          p_actor_email?: string
          p_actor_id: string
          p_delta: number
          p_entry_id: string
          p_kind: string
          p_reason: string
          p_reset_to?: number
          p_user_id: string
        }
        Returns: number
      }
      selliboo_tx_claim_webhook_job: {
        Args: {
          p_ignore_next_attempt?: boolean
          p_job_id?: string
          p_lease_seconds?: number
          p_now?: string
          p_worker_id: string
        }
        Returns: {
          app_id: string
          asset_id: string
          attempts: number
          completed_at: string | null
          conversation_key: string
          created_at: string
          dead_lettered_at: string | null
          encrypted_payload: string | null
          endpoint: string
          event_kind: string
          field: string
          id: string
          idempotency_key: string
          last_error: string | null
          last_replayed_at: string | null
          last_replayed_by: string | null
          latency_ms: number | null
          lease_token: string | null
          locked_by: string | null
          locked_until: string | null
          max_attempts: number
          next_attempt_at: string
          payload: NonNullable<Json>
          payload_summary: string
          processing_started_at: string | null
          provider: string
          raw_expires_at: string
          raw_payload_sha256: string
          raw_purged_at: string | null
          receipt_id: string | null
          replay_count: number
          sequence_no: number
          signature_verified: boolean
          status: string
          tenant_slug: string
          tenant_user_id: string
          updated_at: string
          verified_secret_source: string
          version: number
        }[]
        SetofOptions: {
          from: "*"
          to: "webhook_queue_jobs"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      selliboo_tx_complete_webhook_job: {
        Args: {
          p_job_id: string
          p_latency_ms: number
          p_lease_token: string
          p_now?: string
        }
        Returns: boolean
      }
      selliboo_tx_create_ad_hierarchy: {
        Args: {
          p_ad: Json
          p_ad_set: Json
          p_audit: Json
          p_campaign: Json
          p_user_id: string
        }
        Returns: Json
      }
      selliboo_tx_delete_tenant_data: {
        Args: { p_user_id: string }
        Returns: Json
      }
      selliboo_tx_enqueue_webhook_batch: {
        Args: {
          p_idem_expires_at: string
          p_ignored_count?: number
          p_items: Json
          p_receipt: Json
        }
        Returns: Json
      }
      selliboo_tx_fail_webhook_job: {
        Args: {
          p_dlq_expires_at: string
          p_error: string
          p_job_id: string
          p_lease_token: string
          p_now?: string
          p_retry_delay_ms: number
        }
        Returns: string
      }
      selliboo_tx_increment_analytics: {
        Args: {
          p_day_key?: string
          p_event: string
          p_product_id?: string
          p_revenue?: number
          p_user_id: string
        }
        Returns: undefined
      }
      selliboo_tx_record_checkout_bundle: {
        Args: {
          p_coupon_code?: string
          p_day_key?: string
          p_inquiry: Json
          p_payment_tx: Json
          p_pending_order: Json
          p_phone_tail?: string
          p_revenue?: number
          p_storefront_slug?: string
          p_user_id: string
        }
        Returns: Json
      }
      selliboo_tx_record_webhook_reject: {
        Args: {
          p_detail: string
          p_endpoint: string
          p_now?: string
          p_reason: string
          p_spike_threshold?: number
        }
        Returns: undefined
      }
      selliboo_tx_recover_expired_webhook_leases: {
        Args: { p_now?: string }
        Returns: string[]
      }
    }
    Enums: {
      app_role: "admin" | "moderator" | "user"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "moderator", "user"],
    },
  },
} as const
