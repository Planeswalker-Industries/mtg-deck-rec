export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      account_journey_starts: {
        Row: {
          build: number
          last_started_at: string
          paste: number
          user_id: string
        }
        Insert: {
          build?: number
          last_started_at?: string
          paste?: number
          user_id: string
        }
        Update: {
          build?: number
          last_started_at?: string
          paste?: number
          user_id?: string
        }
        Relationships: []
      }
      admin_alerts_sent: {
        Row: {
          kind: string
          ref: string
          sent_at: string
        }
        Insert: {
          kind: string
          ref: string
          sent_at?: string
        }
        Update: {
          kind?: string
          ref?: string
          sent_at?: string
        }
        Relationships: []
      }
      app_config: {
        Row: {
          is_public: boolean
          key: string
          updated_at: string
          value: Json
        }
        Insert: {
          is_public?: boolean
          key: string
          updated_at?: string
          value: Json
        }
        Update: {
          is_public?: boolean
          key?: string
          updated_at?: string
          value?: Json
        }
        Relationships: []
      }
      audit_log: {
        Row: {
          action: string
          actor: string | null
          created_at: string
          id: number
          payload: Json | null
        }
        Insert: {
          action: string
          actor?: string | null
          created_at?: string
          id?: never
          payload?: Json | null
        }
        Update: {
          action?: string
          actor?: string | null
          created_at?: string
          id?: never
          payload?: Json | null
        }
        Relationships: []
      }
      buy_counts: {
        Row: {
          day: string
          placement: string
          sessions: number
          signed_in: boolean
          store: string
        }
        Insert: {
          day: string
          placement: string
          sessions?: number
          signed_in: boolean
          store: string
        }
        Update: {
          day?: string
          placement?: string
          sessions?: number
          signed_in?: boolean
          store?: string
        }
        Relationships: []
      }
      card_global_stats: {
        Row: {
          band_decks_with: number[] | null
          card_id: number
          computed_at: string
          decks_with: number
          eligible_decks: number
          rate: number
        }
        Insert: {
          band_decks_with?: number[] | null
          card_id: number
          computed_at?: string
          decks_with: number
          eligible_decks: number
          rate: number
        }
        Update: {
          band_decks_with?: number[] | null
          card_id?: number
          computed_at?: string
          decks_with?: number
          eligible_decks?: number
          rate?: number
        }
        Relationships: [
          {
            foreignKeyName: "card_global_stats_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: true
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      card_names: {
        Row: {
          card_id: number
          kind: string
          name_loose: string | null
          name_normalized: string
        }
        Insert: {
          card_id: number
          kind: string
          name_loose?: string | null
          name_normalized: string
        }
        Update: {
          card_id?: number
          kind?: string
          name_loose?: string | null
          name_normalized?: string
        }
        Relationships: [
          {
            foreignKeyName: "card_names_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      card_pairs: {
        Row: {
          card_a: number
          card_b: number
          lift: number
          pair_decks: number
        }
        Insert: {
          card_a: number
          card_b: number
          lift: number
          pair_decks: number
        }
        Update: {
          card_a?: number
          card_b?: number
          lift?: number
          pair_decks?: number
        }
        Relationships: [
          {
            foreignKeyName: "card_pairs_card_a_fkey"
            columns: ["card_a"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "card_pairs_card_b_fkey"
            columns: ["card_b"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      card_roles: {
        Row: {
          card_id: number
          role_id: string
        }
        Insert: {
          card_id: number
          role_id: string
        }
        Update: {
          card_id?: number
          role_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "card_roles_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "card_roles_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "tags"
            referencedColumns: ["id"]
          },
        ]
      }
      card_stats: {
        Row: {
          card_id: number
          cheapest_finish: string | null
          cheapest_printing_id: string | null
          cheapest_usd: number | null
          commander_products: number
          computed_at: string
          first_printed_at: string | null
          job_tag_ids: string[] | null
          named_types: string[] | null
          paper_printings: number
          paper_sets: number
          separate_jobs: number | null
          staple_score: number
        }
        Insert: {
          card_id: number
          cheapest_finish?: string | null
          cheapest_printing_id?: string | null
          cheapest_usd?: number | null
          commander_products: number
          computed_at?: string
          first_printed_at?: string | null
          job_tag_ids?: string[] | null
          named_types?: string[] | null
          paper_printings: number
          paper_sets: number
          separate_jobs?: number | null
          staple_score?: number
        }
        Update: {
          card_id?: number
          cheapest_finish?: string | null
          cheapest_printing_id?: string | null
          cheapest_usd?: number | null
          commander_products?: number
          computed_at?: string
          first_printed_at?: string | null
          job_tag_ids?: string[] | null
          named_types?: string[] | null
          paper_printings?: number
          paper_sets?: number
          separate_jobs?: number | null
          staple_score?: number
        }
        Relationships: [
          {
            foreignKeyName: "card_stats_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: true
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "card_stats_cheapest_printing_id_fkey"
            columns: ["cheapest_printing_id"]
            isOneToOne: false
            referencedRelation: "printings"
            referencedColumns: ["id"]
          },
        ]
      }
      card_substitutes: {
        Row: {
          card_id: number
          is_functional_twin: boolean
          substitute_id: number
          tag_similarity: number
        }
        Insert: {
          card_id: number
          is_functional_twin: boolean
          substitute_id: number
          tag_similarity: number
        }
        Update: {
          card_id?: number
          is_functional_twin?: boolean
          substitute_id?: number
          tag_similarity?: number
        }
        Relationships: [
          {
            foreignKeyName: "card_substitutes_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      card_tags: {
        Row: {
          card_id: number
          tag_id: string
          weight: number
          weight_raw: string
        }
        Insert: {
          card_id: number
          tag_id: string
          weight: number
          weight_raw: string
        }
        Update: {
          card_id?: number
          tag_id?: string
          weight?: number
          weight_raw?: string
        }
        Relationships: [
          {
            foreignKeyName: "card_tags_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "card_tags_tag_id_fkey"
            columns: ["tag_id"]
            isOneToOne: false
            referencedRelation: "tags"
            referencedColumns: ["id"]
          },
        ]
      }
      cards: {
        Row: {
          artist: string | null
          can_be_commander: boolean
          card_faces: Json | null
          color_identity: number
          color_indicator: number | null
          colors: number | null
          content_hash: string
          copy_limit: number | null
          defense: string | null
          deleted_at: string | null
          equivalence_base_id: number | null
          fetchable_basic_only: boolean
          fetchable_mana: string[] | null
          game_changer: boolean
          id: number
          images: Json | null
          is_basic_land: boolean
          is_digital_only: boolean
          keywords: string[]
          layout: string
          legal_commander: string
          legalities: Json
          loyalty: string | null
          mana_cost: string | null
          mana_value: number
          name: string
          name_normalized: string
          oracle_id: string
          oracle_text: string | null
          partner_kind: string | null
          partner_qualifier: string | null
          power: string | null
          prices_as_of: string | null
          produced_mana: string[] | null
          reference_price_finish: string | null
          reference_price_usd: number | null
          released_at: string | null
          reserved: boolean
          rules_hash: string | null
          scryfall_game_changer: boolean
          scryfall_uri: string
          slug: string
          toughness: string | null
          type_line: string
          updated_at: string
        }
        Insert: {
          artist?: string | null
          can_be_commander: boolean
          card_faces?: Json | null
          color_identity: number
          color_indicator?: number | null
          colors?: number | null
          content_hash: string
          copy_limit?: number | null
          defense?: string | null
          deleted_at?: string | null
          equivalence_base_id?: number | null
          fetchable_basic_only?: boolean
          fetchable_mana?: string[] | null
          game_changer?: boolean
          id?: never
          images?: Json | null
          is_basic_land: boolean
          is_digital_only: boolean
          keywords?: string[]
          layout: string
          legal_commander: string
          legalities: Json
          loyalty?: string | null
          mana_cost?: string | null
          mana_value: number
          name: string
          name_normalized: string
          oracle_id: string
          oracle_text?: string | null
          partner_kind?: string | null
          partner_qualifier?: string | null
          power?: string | null
          prices_as_of?: string | null
          produced_mana?: string[] | null
          reference_price_finish?: string | null
          reference_price_usd?: number | null
          released_at?: string | null
          reserved?: boolean
          rules_hash?: string | null
          scryfall_game_changer?: boolean
          scryfall_uri: string
          slug: string
          toughness?: string | null
          type_line: string
          updated_at?: string
        }
        Update: {
          artist?: string | null
          can_be_commander?: boolean
          card_faces?: Json | null
          color_identity?: number
          color_indicator?: number | null
          colors?: number | null
          content_hash?: string
          copy_limit?: number | null
          defense?: string | null
          deleted_at?: string | null
          equivalence_base_id?: number | null
          fetchable_basic_only?: boolean
          fetchable_mana?: string[] | null
          game_changer?: boolean
          id?: never
          images?: Json | null
          is_basic_land?: boolean
          is_digital_only?: boolean
          keywords?: string[]
          layout?: string
          legal_commander?: string
          legalities?: Json
          loyalty?: string | null
          mana_cost?: string | null
          mana_value?: number
          name?: string
          name_normalized?: string
          oracle_id?: string
          oracle_text?: string | null
          partner_kind?: string | null
          partner_qualifier?: string | null
          power?: string | null
          prices_as_of?: string | null
          produced_mana?: string[] | null
          reference_price_finish?: string | null
          reference_price_usd?: number | null
          released_at?: string | null
          reserved?: boolean
          rules_hash?: string | null
          scryfall_game_changer?: boolean
          scryfall_uri?: string
          slug?: string
          toughness?: string | null
          type_line?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cards_equivalence_base_id_fkey"
            columns: ["equivalence_base_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      collection_import_rows: {
        Row: {
          card_id: number | null
          condition: string
          finish: string
          import_id: number
          lang: string
          printing_id: string | null
          quantity: number
          token_printing_id: string | null
        }
        Insert: {
          card_id?: number | null
          condition: string
          finish: string
          import_id: number
          lang: string
          printing_id?: string | null
          quantity: number
          token_printing_id?: string | null
        }
        Update: {
          card_id?: number | null
          condition?: string
          finish?: string
          import_id?: number
          lang?: string
          printing_id?: string | null
          quantity?: number
          token_printing_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "collection_import_rows_import_id_fkey"
            columns: ["import_id"]
            isOneToOne: false
            referencedRelation: "collection_imports"
            referencedColumns: ["id"]
          },
        ]
      }
      collection_imports: {
        Row: {
          committed_at: string | null
          created_at: string
          id: number
          mode: string
          rows_total: number
          source_app: string
          status: string
          user_id: string
        }
        Insert: {
          committed_at?: string | null
          created_at?: string
          id?: never
          mode: string
          rows_total?: number
          source_app: string
          status?: string
          user_id: string
        }
        Update: {
          committed_at?: string | null
          created_at?: string
          id?: never
          mode?: string
          rows_total?: number
          source_app?: string
          status?: string
          user_id?: string
        }
        Relationships: []
      }
      collection_items: {
        Row: {
          card_id: number
          condition: string
          finish: string
          id: number
          import_id: number | null
          lang: string
          printing_id: string | null
          quantity: number
          updated_at: string
          user_id: string
        }
        Insert: {
          card_id: number
          condition: string
          finish: string
          id?: never
          import_id?: number | null
          lang: string
          printing_id?: string | null
          quantity: number
          updated_at?: string
          user_id: string
        }
        Update: {
          card_id?: number
          condition?: string
          finish?: string
          id?: never
          import_id?: number | null
          lang?: string
          printing_id?: string | null
          quantity?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "collection_items_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collection_items_import_id_fkey"
            columns: ["import_id"]
            isOneToOne: false
            referencedRelation: "collection_imports"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collection_items_printing_id_fkey"
            columns: ["printing_id"]
            isOneToOne: false
            referencedRelation: "printings"
            referencedColumns: ["id"]
          },
        ]
      }
      collection_printing_choices: {
        Row: {
          card_id: number
          finish: string
          printing_id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          card_id: number
          finish: string
          printing_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          card_id?: number
          finish?: string
          printing_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "collection_printing_choices_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collection_printing_choices_printing_id_fkey"
            columns: ["printing_id"]
            isOneToOne: false
            referencedRelation: "printings"
            referencedColumns: ["id"]
          },
        ]
      }
      collection_settings: {
        Row: {
          art_card_id: number | null
          art_printing_id: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          art_card_id?: number | null
          art_printing_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          art_card_id?: number | null
          art_printing_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "collection_settings_art_card_id_fkey"
            columns: ["art_card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "collection_settings_art_printing_id_fkey"
            columns: ["art_printing_id"]
            isOneToOne: false
            referencedRelation: "printings"
            referencedColumns: ["id"]
          },
        ]
      }
      collection_shares: {
        Row: {
          code: string
          is_shared: boolean
          updated_at: string
          user_id: string
        }
        Insert: {
          code?: string
          is_shared?: boolean
          updated_at?: string
          user_id: string
        }
        Update: {
          code?: string
          is_shared?: boolean
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      collection_tokens: {
        Row: {
          condition: string
          finish: string
          id: number
          lang: string
          quantity: number
          token_printing_id: string
          updated_at: string
          user_id: string
        }
        Insert: {
          condition: string
          finish: string
          id?: never
          lang: string
          quantity: number
          token_printing_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          condition?: string
          finish?: string
          id?: never
          lang?: string
          quantity?: number
          token_printing_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "collection_tokens_token_printing_id_fkey"
            columns: ["token_printing_id"]
            isOneToOne: false
            referencedRelation: "token_printings"
            referencedColumns: ["id"]
          },
        ]
      }
      commander_band_stats: {
        Row: {
          band: string
          basic_land_count: number
          commander_key_id: number
          computed_at: string
          curve_profile: Json
          deck_count: number
          land_count: number
          role_profile: Json
          type_profile: Json
        }
        Insert: {
          band: string
          basic_land_count: number
          commander_key_id: number
          computed_at?: string
          curve_profile?: Json
          deck_count: number
          land_count: number
          role_profile?: Json
          type_profile?: Json
        }
        Update: {
          band?: string
          basic_land_count?: number
          commander_key_id?: number
          computed_at?: string
          curve_profile?: Json
          deck_count?: number
          land_count?: number
          role_profile?: Json
          type_profile?: Json
        }
        Relationships: [
          {
            foreignKeyName: "commander_band_stats_commander_key_id_fkey"
            columns: ["commander_key_id"]
            isOneToOne: false
            referencedRelation: "commander_keys"
            referencedColumns: ["id"]
          },
        ]
      }
      commander_card_lists: {
        Row: {
          card_ids: number[]
          commander_key_id: number
          decks_with: number[]
          eligible_decks: number[]
        }
        Insert: {
          card_ids: number[]
          commander_key_id: number
          decks_with: number[]
          eligible_decks: number[]
        }
        Update: {
          card_ids?: number[]
          commander_key_id?: number
          decks_with?: number[]
          eligible_decks?: number[]
        }
        Relationships: [
          {
            foreignKeyName: "commander_card_lists_commander_key_id_fkey"
            columns: ["commander_key_id"]
            isOneToOne: true
            referencedRelation: "commander_keys"
            referencedColumns: ["id"]
          },
        ]
      }
      commander_card_pairs: {
        Row: {
          card_a: number
          card_b: number
          commander_1: number
          commander_2: number
          lift: number
          pair_decks: number
        }
        Insert: {
          card_a: number
          card_b: number
          commander_1: number
          commander_2?: number
          lift: number
          pair_decks: number
        }
        Update: {
          card_a?: number
          card_b?: number
          commander_1?: number
          commander_2?: number
          lift?: number
          pair_decks?: number
        }
        Relationships: [
          {
            foreignKeyName: "commander_card_pairs_card_a_fkey"
            columns: ["card_a"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commander_card_pairs_card_b_fkey"
            columns: ["card_b"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      commander_card_priors: {
        Row: {
          card_id: number
          commander_1: number
          commander_2: number
          prior_decks: number
          prior_rate: number
        }
        Insert: {
          card_id: number
          commander_1: number
          commander_2: number
          prior_decks: number
          prior_rate: number
        }
        Update: {
          card_id?: number
          commander_1?: number
          commander_2?: number
          prior_decks?: number
          prior_rate?: number
        }
        Relationships: [
          {
            foreignKeyName: "commander_card_priors_commander_1_fkey"
            columns: ["commander_1"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      commander_card_scores: {
        Row: {
          band_decks_with: number[] | null
          card_id: number
          commander_1: number
          commander_2: number
          commander_decks: number
          corpus_value: number | null
          decks_with: number
          pool_score: number
          prior_decks: number | null
          prior_rate: number | null
          weight_scale: number | null
        }
        Insert: {
          band_decks_with?: number[] | null
          card_id: number
          commander_1: number
          commander_2?: number
          commander_decks: number
          corpus_value?: number | null
          decks_with: number
          pool_score: number
          prior_decks?: number | null
          prior_rate?: number | null
          weight_scale?: number | null
        }
        Update: {
          band_decks_with?: number[] | null
          card_id?: number
          commander_1?: number
          commander_2?: number
          commander_decks?: number
          corpus_value?: number | null
          decks_with?: number
          pool_score?: number
          prior_decks?: number | null
          prior_rate?: number | null
          weight_scale?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "commander_card_scores_commander_1_fkey"
            columns: ["commander_1"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      commander_card_stats: {
        Row: {
          band_decks_with: number[] | null
          card_id: number
          commander_key_id: number
          decks_with: number
          eligible_decks: number | null
          inclusion_shrunk: number
          synergy: number
        }
        Insert: {
          band_decks_with?: number[] | null
          card_id: number
          commander_key_id: number
          decks_with: number
          eligible_decks?: number | null
          inclusion_shrunk: number
          synergy: number
        }
        Update: {
          band_decks_with?: number[] | null
          card_id?: number
          commander_key_id?: number
          decks_with?: number
          eligible_decks?: number | null
          inclusion_shrunk?: number
          synergy?: number
        }
        Relationships: [
          {
            foreignKeyName: "commander_card_stats_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commander_card_stats_commander_key_id_fkey"
            columns: ["commander_key_id"]
            isOneToOne: false
            referencedRelation: "commander_keys"
            referencedColumns: ["id"]
          },
        ]
      }
      commander_keys: {
        Row: {
          color_identity: number
          commander_1: number
          commander_2: number | null
          created_at: string
          id: number
          slug: string
        }
        Insert: {
          color_identity: number
          commander_1: number
          commander_2?: number | null
          created_at?: string
          id?: never
          slug: string
        }
        Update: {
          color_identity?: number
          commander_1?: number
          commander_2?: number | null
          created_at?: string
          id?: never
          slug?: string
        }
        Relationships: [
          {
            foreignKeyName: "commander_keys_commander_1_fkey"
            columns: ["commander_1"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commander_keys_commander_2_fkey"
            columns: ["commander_2"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      commander_pair_pool: {
        Row: {
          card_id: number
          commander_1: number
          commander_2: number
          pool_score: number
        }
        Insert: {
          card_id: number
          commander_1: number
          commander_2: number
          pool_score: number
        }
        Update: {
          card_id?: number
          commander_1?: number
          commander_2?: number
          pool_score?: number
        }
        Relationships: [
          {
            foreignKeyName: "commander_pair_pool_commander_1_fkey"
            columns: ["commander_1"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      commander_requests: {
        Row: {
          client_key: string | null
          commander_card_id: number
          created_at: string
          decks_collected: number
          decks_listed: number | null
          decks_target: number
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          id: number
          started_at: string | null
          status: Database["public"]["Enums"]["commander_request_status"]
          updated_at: string
        }
        Insert: {
          client_key?: string | null
          commander_card_id: number
          created_at?: string
          decks_collected?: number
          decks_listed?: number | null
          decks_target: number
          error?: string | null
          finished_at?: string | null
          heartbeat_at?: string | null
          id?: never
          started_at?: string | null
          status?: Database["public"]["Enums"]["commander_request_status"]
          updated_at?: string
        }
        Update: {
          client_key?: string | null
          commander_card_id?: number
          created_at?: string
          decks_collected?: number
          decks_listed?: number | null
          decks_target?: number
          error?: string | null
          finished_at?: string | null
          heartbeat_at?: string | null
          id?: never
          started_at?: string | null
          status?: Database["public"]["Enums"]["commander_request_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "commander_requests_commander_card_id_fkey"
            columns: ["commander_card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      commander_sets: {
        Row: {
          commander_1: number
          commander_2: number
          derived: boolean
          edhrec_curve_profile: Json | null
          edhrec_decks: number | null
          edhrec_floor: number | null
          edhrec_role_profile: Json | null
          has_sources: boolean
          similar_key_ids: number[] | null
          similar_weights: number[] | null
          tag_counts: number[] | null
          tag_slots: number | null
          use_commander: boolean
        }
        Insert: {
          commander_1: number
          commander_2?: number
          derived?: boolean
          edhrec_curve_profile?: Json | null
          edhrec_decks?: number | null
          edhrec_floor?: number | null
          edhrec_role_profile?: Json | null
          has_sources: boolean
          similar_key_ids?: number[] | null
          similar_weights?: number[] | null
          tag_counts?: number[] | null
          tag_slots?: number | null
          use_commander: boolean
        }
        Update: {
          commander_1?: number
          commander_2?: number
          derived?: boolean
          edhrec_curve_profile?: Json | null
          edhrec_decks?: number | null
          edhrec_floor?: number | null
          edhrec_role_profile?: Json | null
          has_sources?: boolean
          similar_key_ids?: number[] | null
          similar_weights?: number[] | null
          tag_counts?: number[] | null
          tag_slots?: number | null
          use_commander?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "commander_sets_commander_1_fkey"
            columns: ["commander_1"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      commander_stats: {
        Row: {
          basic_land_count: number | null
          bracket_counts: Json
          commander_key_id: number
          computed_at: string
          curve_profile: Json
          deck_count: number
          deck_months: Json
          land_count: number | null
          role_profile: Json
          source_counts: Json
          type_profile: Json
        }
        Insert: {
          basic_land_count?: number | null
          bracket_counts: Json
          commander_key_id: number
          computed_at?: string
          curve_profile?: Json
          deck_count: number
          deck_months?: Json
          land_count?: number | null
          role_profile?: Json
          source_counts: Json
          type_profile?: Json
        }
        Update: {
          basic_land_count?: number | null
          bracket_counts?: Json
          commander_key_id?: number
          computed_at?: string
          curve_profile?: Json
          deck_count?: number
          deck_months?: Json
          land_count?: number | null
          role_profile?: Json
          source_counts?: Json
          type_profile?: Json
        }
        Relationships: [
          {
            foreignKeyName: "commander_stats_commander_key_id_fkey"
            columns: ["commander_key_id"]
            isOneToOne: true
            referencedRelation: "commander_keys"
            referencedColumns: ["id"]
          },
        ]
      }
      corpus_identity_stats: {
        Row: {
          bracket_counts: Json
          color_identity: number
          computed_at: string
          deck_months: Json
        }
        Insert: {
          bracket_counts?: Json
          color_identity: number
          computed_at?: string
          deck_months: Json
        }
        Update: {
          bracket_counts?: Json
          color_identity?: number
          computed_at?: string
          deck_months?: Json
        }
        Relationships: []
      }
      deck_budgets: {
        Row: {
          card_cap_usd: number | null
          deck_id: string
          spend_usd: number | null
          updated_at: string
        }
        Insert: {
          card_cap_usd?: number | null
          deck_id: string
          spend_usd?: number | null
          updated_at?: string
        }
        Update: {
          card_cap_usd?: number | null
          deck_id?: string
          spend_usd?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "deck_budgets_deck_id_fkey"
            columns: ["deck_id"]
            isOneToOne: true
            referencedRelation: "decks"
            referencedColumns: ["id"]
          },
        ]
      }
      deck_builders: {
        Row: {
          deck_id: string
          first_at: string
          user_id: string
        }
        Insert: {
          deck_id: string
          first_at?: string
          user_id: string
        }
        Update: {
          deck_id?: string
          first_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "deck_builders_deck_id_fkey"
            columns: ["deck_id"]
            isOneToOne: false
            referencedRelation: "decks"
            referencedColumns: ["id"]
          },
        ]
      }
      deck_cards: {
        Row: {
          app_placed: boolean
          card_id: number
          deck_id: string
          printing_from_list: boolean
          printing_id: string | null
          quantity: number
          section: string
        }
        Insert: {
          app_placed?: boolean
          card_id: number
          deck_id: string
          printing_from_list?: boolean
          printing_id?: string | null
          quantity: number
          section: string
        }
        Update: {
          app_placed?: boolean
          card_id?: number
          deck_id?: string
          printing_from_list?: boolean
          printing_id?: string | null
          quantity?: number
          section?: string
        }
        Relationships: [
          {
            foreignKeyName: "deck_cards_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deck_cards_deck_id_fkey"
            columns: ["deck_id"]
            isOneToOne: false
            referencedRelation: "decks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "deck_cards_printing_id_fkey"
            columns: ["printing_id"]
            isOneToOne: false
            referencedRelation: "printings"
            referencedColumns: ["id"]
          },
        ]
      }
      deck_snapshots: {
        Row: {
          cards: Json
          created_at: string
          deck_id: string
          kind: string
        }
        Insert: {
          cards: Json
          created_at?: string
          deck_id: string
          kind: string
        }
        Update: {
          cards?: Json
          created_at?: string
          deck_id?: string
          kind?: string
        }
        Relationships: [
          {
            foreignKeyName: "deck_snapshots_deck_id_fkey"
            columns: ["deck_id"]
            isOneToOne: false
            referencedRelation: "decks"
            referencedColumns: ["id"]
          },
        ]
      }
      decks: {
        Row: {
          bracket: number | null
          built_count: number
          card_count: number
          code: string
          color_identity: number
          commander_1: number | null
          commander_2: number | null
          competitive: boolean
          copied_from: string | null
          copied_from_player: boolean
          created_at: string
          family_id: string | null
          id: string
          is_built: boolean
          is_public: boolean
          name: string
          stat_choices: Json
          updated_at: string
          user_id: string
        }
        Insert: {
          bracket?: number | null
          built_count?: number
          card_count?: number
          code?: string
          color_identity?: number
          commander_1?: number | null
          commander_2?: number | null
          competitive?: boolean
          copied_from?: string | null
          copied_from_player?: boolean
          created_at?: string
          family_id?: string | null
          id?: string
          is_built?: boolean
          is_public?: boolean
          name: string
          stat_choices?: Json
          updated_at?: string
          user_id: string
        }
        Update: {
          bracket?: number | null
          built_count?: number
          card_count?: number
          code?: string
          color_identity?: number
          commander_1?: number | null
          commander_2?: number | null
          competitive?: boolean
          copied_from?: string | null
          copied_from_player?: boolean
          created_at?: string
          family_id?: string | null
          id?: string
          is_built?: boolean
          is_public?: boolean
          name?: string
          stat_choices?: Json
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "decks_commander_1_fkey"
            columns: ["commander_1"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "decks_commander_2_fkey"
            columns: ["commander_2"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "decks_copied_from_fkey"
            columns: ["copied_from"]
            isOneToOne: false
            referencedRelation: "decks"
            referencedColumns: ["id"]
          },
        ]
      }
      ease_models: {
        Row: {
          card_ids: number[]
          checked_at: string
          color_identity: number | null
          commander_key_id: number | null
          deck_hash: string
          fitted_at: string
          generation: number
          id: number
          links: number | null
        }
        Insert: {
          card_ids: number[]
          checked_at?: string
          color_identity?: number | null
          commander_key_id?: number | null
          deck_hash: string
          fitted_at?: string
          generation: number
          id?: never
          links?: number | null
        }
        Update: {
          card_ids?: number[]
          checked_at?: string
          color_identity?: number | null
          commander_key_id?: number | null
          deck_hash?: string
          fitted_at?: string
          generation?: number
          id?: never
          links?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "ease_models_commander_key_id_fkey"
            columns: ["commander_key_id"]
            isOneToOne: true
            referencedRelation: "commander_keys"
            referencedColumns: ["id"]
          },
        ]
      }
      ease_weights: {
        Row: {
          card_id: number
          model_id: number
          weights: string
        }
        Insert: {
          card_id: number
          model_id: number
          weights: string
        }
        Update: {
          card_id?: number
          model_id?: number
          weights?: string
        }
        Relationships: [
          {
            foreignKeyName: "ease_weights_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "ease_weights_model_id_fkey"
            columns: ["model_id"]
            isOneToOne: false
            referencedRelation: "ease_models"
            referencedColumns: ["id"]
          },
        ]
      }
      error_events: {
        Row: {
          detail: Json
          id: number
          message: string
          occurred_at: string
          page_path: string | null
          ticket_id: number
          user_id: string | null
        }
        Insert: {
          detail?: Json
          id?: never
          message: string
          occurred_at?: string
          page_path?: string | null
          ticket_id: number
          user_id?: string | null
        }
        Update: {
          detail?: Json
          id?: never
          message?: string
          occurred_at?: string
          page_path?: string | null
          ticket_id?: number
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "error_events_ticket_id_fkey"
            columns: ["ticket_id"]
            isOneToOne: false
            referencedRelation: "error_tickets"
            referencedColumns: ["id"]
          },
        ]
      }
      error_mutes: {
        Row: {
          area: string
          code: string | null
          created_at: string
          created_by: string | null
          id: number
        }
        Insert: {
          area: string
          code?: string | null
          created_at?: string
          created_by?: string | null
          id?: never
        }
        Update: {
          area?: string
          code?: string | null
          created_at?: string
          created_by?: string | null
          id?: never
        }
        Relationships: []
      }
      error_tickets: {
        Row: {
          area: string
          code: string | null
          fingerprint: string
          first_seen_at: string
          id: number
          last_seen_at: string
          level: string
          message: string
          occurrences: number
          origin: string
          page_path: string | null
          recurrence_of: number | null
          resolved_at: string | null
          resolved_by: string | null
          source: string
        }
        Insert: {
          area: string
          code?: string | null
          fingerprint: string
          first_seen_at?: string
          id?: never
          last_seen_at?: string
          level: string
          message: string
          occurrences?: number
          origin?: string
          page_path?: string | null
          recurrence_of?: number | null
          resolved_at?: string | null
          resolved_by?: string | null
          source: string
        }
        Update: {
          area?: string
          code?: string | null
          fingerprint?: string
          first_seen_at?: string
          id?: never
          last_seen_at?: string
          level?: string
          message?: string
          occurrences?: number
          origin?: string
          page_path?: string | null
          recurrence_of?: number | null
          resolved_at?: string | null
          resolved_by?: string | null
          source?: string
        }
        Relationships: [
          {
            foreignKeyName: "error_tickets_recurrence_of_fkey"
            columns: ["recurrence_of"]
            isOneToOne: false
            referencedRelation: "error_tickets"
            referencedColumns: ["id"]
          },
        ]
      }
      feedback_report_replies: {
        Row: {
          created_at: string
          failure: string | null
          finished_at: string | null
          id: number
          message: string
          provider_message_id: string | null
          report_id: number
          sent_by: string | null
          status: string
        }
        Insert: {
          created_at?: string
          failure?: string | null
          finished_at?: string | null
          id?: never
          message: string
          provider_message_id?: string | null
          report_id: number
          sent_by?: string | null
          status?: string
        }
        Update: {
          created_at?: string
          failure?: string | null
          finished_at?: string | null
          id?: never
          message?: string
          provider_message_id?: string | null
          report_id?: number
          sent_by?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "feedback_report_replies_report_id_fkey"
            columns: ["report_id"]
            isOneToOne: false
            referencedRelation: "feedback_reports"
            referencedColumns: ["id"]
          },
        ]
      }
      feedback_reports: {
        Row: {
          created_at: string
          id: number
          message: string
          page_path: string
          resolved_at: string | null
          resolved_by: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: never
          message: string
          page_path: string
          resolved_at?: string | null
          resolved_by?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          id?: never
          message?: string
          page_path?: string
          resolved_at?: string | null
          resolved_by?: string | null
          user_id?: string
        }
        Relationships: []
      }
      formats: {
        Row: {
          code: string
          deck_size: number
          has_command_zone: boolean
          name: string
          scryfall_legality_key: string
          singleton: boolean
          uses_color_identity: boolean
        }
        Insert: {
          code: string
          deck_size: number
          has_command_zone: boolean
          name: string
          scryfall_legality_key: string
          singleton: boolean
          uses_color_identity: boolean
        }
        Update: {
          code?: string
          deck_size?: number
          has_command_zone?: boolean
          name?: string
          scryfall_legality_key?: string
          singleton?: boolean
          uses_color_identity?: boolean
        }
        Relationships: []
      }
      game_changer_cards: {
        Row: {
          card_id: number
          category_key: string
          source_url: string | null
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          card_id: number
          category_key: string
          source_url?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          card_id?: number
          category_key?: string
          source_url?: string | null
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "game_changer_cards_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: true
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "game_changer_cards_category_key_fkey"
            columns: ["category_key"]
            isOneToOne: false
            referencedRelation: "game_changer_categories"
            referencedColumns: ["key"]
          },
        ]
      }
      game_changer_categories: {
        Row: {
          key: string
          name: string
          sort: number
        }
        Insert: {
          key: string
          name: string
          sort: number
        }
        Update: {
          key?: string
          name?: string
          sort?: number
        }
        Relationships: []
      }
      grade_globals: {
        Row: {
          key: string
          value: Json
        }
        Insert: {
          key: string
          value: Json
        }
        Update: {
          key?: string
          value?: Json
        }
        Relationships: []
      }
      job_stats: {
        Row: {
          identity: number
          median_mv: number
          play_by_mv: number[]
          tag_id: string
        }
        Insert: {
          identity: number
          median_mv: number
          play_by_mv: number[]
          tag_id: string
        }
        Update: {
          identity?: number
          median_mv?: number
          play_by_mv?: number[]
          tag_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "job_stats_tag_id_fkey"
            columns: ["tag_id"]
            isOneToOne: false
            referencedRelation: "tags"
            referencedColumns: ["id"]
          },
        ]
      }
      journey_starts_hourly: {
        Row: {
          hour: string
          kind: string
          signed_in: boolean
          starts: number
        }
        Insert: {
          hour: string
          kind: string
          signed_in: boolean
          starts?: number
        }
        Update: {
          hour?: string
          kind?: string
          signed_in?: boolean
          starts?: number
        }
        Relationships: []
      }
      mtgjson_precons: {
        Row: {
          card_ids: number[]
          commander_ids: number[]
          name: string
          quantities: number[]
          released_on: string
          set_code: string
          slug: string
          source_url: string | null
        }
        Insert: {
          card_ids: number[]
          commander_ids: number[]
          name: string
          quantities: number[]
          released_on: string
          set_code: string
          slug: string
          source_url?: string | null
        }
        Update: {
          card_ids?: number[]
          commander_ids?: number[]
          name?: string
          quantities?: number[]
          released_on?: string
          set_code?: string
          slug?: string
          source_url?: string | null
        }
        Relationships: []
      }
      partner_card_totals: {
        Row: {
          card_id: number
          commander_id: number
          decks_with: number
          too_early: number
        }
        Insert: {
          card_id: number
          commander_id: number
          decks_with: number
          too_early: number
        }
        Update: {
          card_id?: number
          commander_id?: number
          decks_with?: number
          too_early?: number
        }
        Relationships: [
          {
            foreignKeyName: "partner_card_totals_commander_id_fkey"
            columns: ["commander_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      platform_admins: {
        Row: {
          created_at: string
          granted_by: string | null
          note: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          granted_by?: string | null
          note?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          granted_by?: string | null
          note?: string | null
          user_id?: string
        }
        Relationships: []
      }
      precompute_state: {
        Row: {
          part: string
          updated_at: string
          version: Json
        }
        Insert: {
          part: string
          updated_at?: string
          version?: Json
        }
        Update: {
          part?: string
          updated_at?: string
          version?: Json
        }
        Relationships: []
      }
      printings: {
        Row: {
          artist: string | null
          card_id: number
          collector_number: string
          content_hash: string
          deleted_at: string | null
          finishes: string[]
          id: string
          is_digital: boolean
          lang: string
          prices_as_of: string | null
          rarity: number | null
          released_at: string | null
          set_code: string
          tcgplayer_etched_id: number | null
          tcgplayer_id: number | null
          usd: number | null
          usd_etched: number | null
          usd_foil: number | null
        }
        Insert: {
          artist?: string | null
          card_id: number
          collector_number: string
          content_hash: string
          deleted_at?: string | null
          finishes: string[]
          id: string
          is_digital: boolean
          lang: string
          prices_as_of?: string | null
          rarity?: number | null
          released_at?: string | null
          set_code: string
          tcgplayer_etched_id?: number | null
          tcgplayer_id?: number | null
          usd?: number | null
          usd_etched?: number | null
          usd_foil?: number | null
        }
        Update: {
          artist?: string | null
          card_id?: number
          collector_number?: string
          content_hash?: string
          deleted_at?: string | null
          finishes?: string[]
          id?: string
          is_digital?: boolean
          lang?: string
          prices_as_of?: string | null
          rarity?: number | null
          released_at?: string | null
          set_code?: string
          tcgplayer_etched_id?: number | null
          tcgplayer_id?: number | null
          usd?: number | null
          usd_etched?: number | null
          usd_foil?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "printings_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          affiliate_preferred: string | null
          cards_judged: number
          created_at: string
          display_name: string | null
          id: string
          tours_on: boolean | null
          tours_seen: string[]
          updated_at: string
        }
        Insert: {
          affiliate_preferred?: string | null
          cards_judged?: number
          created_at?: string
          display_name?: string | null
          id: string
          tours_on?: boolean | null
          tours_seen?: string[]
          updated_at?: string
        }
        Update: {
          affiliate_preferred?: string | null
          cards_judged?: number
          created_at?: string
          display_name?: string | null
          id?: string
          tours_on?: boolean | null
          tours_seen?: string[]
          updated_at?: string
        }
        Relationships: []
      }
      rate_limit_hits: {
        Row: {
          hits: number
          key: string
          window_start: string
        }
        Insert: {
          hits: number
          key: string
          window_start: string
        }
        Update: {
          hits?: number
          key?: string
          window_start?: string
        }
        Relationships: []
      }
      rec_events: {
        Row: {
          batch_id: string
          bracket: number | null
          card_ids: number[]
          collection: string
          commander_ids: number[]
          components: Json | null
          created_at: string
          id: number
          kind: string
          mode: string
          position: number | null
          target_card_id: number | null
          user_id: string | null
          voter_key: string
        }
        Insert: {
          batch_id: string
          bracket?: number | null
          card_ids: number[]
          collection: string
          commander_ids?: number[]
          components?: Json | null
          created_at?: string
          id?: never
          kind: string
          mode: string
          position?: number | null
          target_card_id?: number | null
          user_id?: string | null
          voter_key: string
        }
        Update: {
          batch_id?: string
          bracket?: number | null
          card_ids?: number[]
          collection?: string
          commander_ids?: number[]
          components?: Json | null
          created_at?: string
          id?: never
          kind?: string
          mode?: string
          position?: number | null
          target_card_id?: number | null
          user_id?: string | null
          voter_key?: string
        }
        Relationships: []
      }
      rec_latency_hourly: {
        Row: {
          failures: number
          gave_up: number
          hour: string
          le_ms: number
          requests: number
          route: string
        }
        Insert: {
          failures?: number
          gave_up?: number
          hour: string
          le_ms: number
          requests?: number
          route: string
        }
        Update: {
          failures?: number
          gave_up?: number
          hour?: string
          le_ms?: number
          requests?: number
          route?: string
        }
        Relationships: []
      }
      search_index_queue: {
        Row: {
          collection: string
          document_id: string
          enqueued_at: string
          seq: number
        }
        Insert: {
          collection: string
          document_id: string
          enqueued_at?: string
          seq?: number
        }
        Update: {
          collection?: string
          document_id?: string
          enqueued_at?: string
          seq?: number
        }
        Relationships: []
      }
      search_index_status: {
        Row: {
          checked_at: string
          collections: Json
          id: boolean
          last_drain_at: string | null
          last_drain_job: string | null
          last_drain_removed: number | null
          last_drain_written: number | null
          last_rebuild_at: string | null
        }
        Insert: {
          checked_at?: string
          collections?: Json
          id?: boolean
          last_drain_at?: string | null
          last_drain_job?: string | null
          last_drain_removed?: number | null
          last_drain_written?: number | null
          last_rebuild_at?: string | null
        }
        Update: {
          checked_at?: string
          collections?: Json
          id?: boolean
          last_drain_at?: string | null
          last_drain_job?: string | null
          last_drain_removed?: number | null
          last_drain_written?: number | null
          last_rebuild_at?: string | null
        }
        Relationships: []
      }
      sets: {
        Row: {
          code: string
          name: string
          released_at: string | null
          set_type: string
          updated_at: string
        }
        Insert: {
          code: string
          name: string
          released_at?: string | null
          set_type: string
          updated_at?: string
        }
        Update: {
          code?: string
          name?: string
          released_at?: string | null
          set_type?: string
          updated_at?: string
        }
        Relationships: []
      }
      share_import_sources: {
        Row: {
          disabled_at: string | null
          disabled_reason: string | null
          enabled: boolean
          last_blocked_status: number | null
          source: string
          updated_at: string
        }
        Insert: {
          disabled_at?: string | null
          disabled_reason?: string | null
          enabled?: boolean
          last_blocked_status?: number | null
          source: string
          updated_at?: string
        }
        Update: {
          disabled_at?: string | null
          disabled_reason?: string | null
          enabled?: boolean
          last_blocked_status?: number | null
          source?: string
          updated_at?: string
        }
        Relationships: []
      }
      slug_redirects: {
        Row: {
          kind: string
          old_slug: string
          target_id: number
        }
        Insert: {
          kind: string
          old_slug: string
          target_id: number
        }
        Update: {
          kind?: string
          old_slug?: string
          target_id?: number
        }
        Relationships: []
      }
      spellbook_combo_details: {
        Row: {
          contextual_results: string[]
          notable_setup: boolean
          results: string[]
          template_names: string[]
          variant_id: string
        }
        Insert: {
          contextual_results?: string[]
          notable_setup?: boolean
          results?: string[]
          template_names?: string[]
          variant_id: string
        }
        Update: {
          contextual_results?: string[]
          notable_setup?: boolean
          results?: string[]
          template_names?: string[]
          variant_id?: string
        }
        Relationships: []
      }
      spellbook_combo_pieces: {
        Row: {
          card_id: number
          commander_pieces: number[]
          min_bracket: number
          pieces: number[]
          template_pieces: number
          variant_id: string
        }
        Insert: {
          card_id: number
          commander_pieces?: number[]
          min_bracket: number
          pieces: number[]
          template_pieces?: number
          variant_id: string
        }
        Update: {
          card_id?: number
          commander_pieces?: number[]
          min_bracket?: number
          pieces?: number[]
          template_pieces?: number
          variant_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "spellbook_combo_pieces_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      step_counts: {
        Row: {
          day: string
          from_discovery: boolean
          sessions: number
          signed_in: boolean
          step: string
        }
        Insert: {
          day: string
          from_discovery: boolean
          sessions?: number
          signed_in: boolean
          step: string
        }
        Update: {
          day?: string
          from_discovery?: boolean
          sessions?: number
          signed_in?: boolean
          step?: string
        }
        Relationships: []
      }
      store_prices: {
        Row: {
          card_id: number
          store: string
          url: string | null
          usd: number
        }
        Insert: {
          card_id: number
          store: string
          url?: string | null
          usd: number
        }
        Update: {
          card_id?: number
          store?: string
          url?: string | null
          usd?: number
        }
        Relationships: [
          {
            foreignKeyName: "store_prices_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      substitute_targets: {
        Row: {
          built_at: string
          card_id: number
          tags_hash: string
        }
        Insert: {
          built_at?: string
          card_id: number
          tags_hash: string
        }
        Update: {
          built_at?: string
          card_id?: number
          tags_hash?: string
        }
        Relationships: [
          {
            foreignKeyName: "substitute_targets_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: true
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      swap_votes: {
        Row: {
          commander_ids: number[]
          commander_key_id: number | null
          created_at: string
          id: number
          matched_tag_ids: string[]
          replacement_card_id: number
          session_id: string | null
          shown_card_ids: number[]
          shown_position: number | null
          source: string
          target_card_id: number
          updated_at: string
          user_id: string | null
          value: number
          voter_key: string
        }
        Insert: {
          commander_ids?: number[]
          commander_key_id?: number | null
          created_at?: string
          id?: never
          matched_tag_ids?: string[]
          replacement_card_id: number
          session_id?: string | null
          shown_card_ids?: number[]
          shown_position?: number | null
          source: string
          target_card_id: number
          updated_at?: string
          user_id?: string | null
          value: number
          voter_key: string
        }
        Update: {
          commander_ids?: number[]
          commander_key_id?: number | null
          created_at?: string
          id?: never
          matched_tag_ids?: string[]
          replacement_card_id?: number
          session_id?: string | null
          shown_card_ids?: number[]
          shown_position?: number | null
          source?: string
          target_card_id?: number
          updated_at?: string
          user_id?: string | null
          value?: number
          voter_key?: string
        }
        Relationships: [
          {
            foreignKeyName: "swap_votes_commander_key_id_fkey"
            columns: ["commander_key_id"]
            isOneToOne: false
            referencedRelation: "commander_keys"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "swap_votes_replacement_card_id_fkey"
            columns: ["replacement_card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "swap_votes_target_card_id_fkey"
            columns: ["target_card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      sync_runs: {
        Row: {
          checkpoint: Json | null
          error: string | null
          finished_at: string | null
          heartbeat_at: string
          id: number
          job: Database["public"]["Enums"]["sync_job"]
          metrics: Json | null
          rows_changed: number
          rows_read: number
          source_updated_at: string | null
          source_uri: string | null
          started_at: string
          status: Database["public"]["Enums"]["sync_status"]
          worker_id: string
        }
        Insert: {
          checkpoint?: Json | null
          error?: string | null
          finished_at?: string | null
          heartbeat_at?: string
          id?: never
          job: Database["public"]["Enums"]["sync_job"]
          metrics?: Json | null
          rows_changed?: number
          rows_read?: number
          source_updated_at?: string | null
          source_uri?: string | null
          started_at?: string
          status?: Database["public"]["Enums"]["sync_status"]
          worker_id: string
        }
        Update: {
          checkpoint?: Json | null
          error?: string | null
          finished_at?: string | null
          heartbeat_at?: string
          id?: never
          job?: Database["public"]["Enums"]["sync_job"]
          metrics?: Json | null
          rows_changed?: number
          rows_read?: number
          source_updated_at?: string | null
          source_uri?: string | null
          started_at?: string
          status?: Database["public"]["Enums"]["sync_status"]
          worker_id?: string
        }
        Relationships: []
      }
      tag_closure: {
        Row: {
          ancestor_id: string
          depth: number
          descendant_id: string
        }
        Insert: {
          ancestor_id: string
          depth: number
          descendant_id: string
        }
        Update: {
          ancestor_id?: string
          depth?: number
          descendant_id?: string
        }
        Relationships: []
      }
      tag_edges: {
        Row: {
          child_id: string
          parent_id: string
        }
        Insert: {
          child_id: string
          parent_id: string
        }
        Update: {
          child_id?: string
          parent_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "tag_edges_child_id_fkey"
            columns: ["child_id"]
            isOneToOne: false
            referencedRelation: "tags"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tag_edges_parent_id_fkey"
            columns: ["parent_id"]
            isOneToOne: false
            referencedRelation: "tags"
            referencedColumns: ["id"]
          },
        ]
      }
      tags: {
        Row: {
          card_count: number
          content_hash: string
          deleted_at: string | null
          description: string | null
          disabled: boolean
          disabled_at: string | null
          disabled_by: string | null
          disabled_reason: string | null
          grade_corpus_share: number | null
          grade_idf: number | null
          grade_ordinal: number | null
          id: string
          idf: number
          label: string
          slug: string
          type: string
          updated_at: string
        }
        Insert: {
          card_count?: number
          content_hash: string
          deleted_at?: string | null
          description?: string | null
          disabled?: boolean
          disabled_at?: string | null
          disabled_by?: string | null
          disabled_reason?: string | null
          grade_corpus_share?: number | null
          grade_idf?: number | null
          grade_ordinal?: number | null
          id: string
          idf?: number
          label: string
          slug: string
          type: string
          updated_at?: string
        }
        Update: {
          card_count?: number
          content_hash?: string
          deleted_at?: string | null
          description?: string | null
          disabled?: boolean
          disabled_at?: string | null
          disabled_by?: string | null
          disabled_reason?: string | null
          grade_corpus_share?: number | null
          grade_idf?: number | null
          grade_ordinal?: number | null
          id?: string
          idf?: number
          label?: string
          slug?: string
          type?: string
          updated_at?: string
        }
        Relationships: []
      }
      token_printings: {
        Row: {
          collector_number: string
          content_hash: string
          deleted_at: string | null
          finishes: string[]
          id: string
          images: Json
          name: string
          set_code: string
          tcgplayer_id: number | null
          type_line: string
        }
        Insert: {
          collector_number: string
          content_hash: string
          deleted_at?: string | null
          finishes: string[]
          id: string
          images: Json
          name: string
          set_code: string
          tcgplayer_id?: number | null
          type_line: string
        }
        Update: {
          collector_number?: string
          content_hash?: string
          deleted_at?: string | null
          finishes?: string[]
          id?: string
          images?: Json
          name?: string
          set_code?: string
          tcgplayer_id?: number | null
          type_line?: string
        }
        Relationships: []
      }
      worker_requests: {
        Row: {
          duty: string
          id: number
          picked_at: string | null
          requested_at: string
          requested_by: string | null
        }
        Insert: {
          duty: string
          id?: never
          picked_at?: string | null
          requested_at?: string
          requested_by?: string | null
        }
        Update: {
          duty?: string
          id?: never
          picked_at?: string | null
          requested_at?: string
          requested_by?: string | null
        }
        Relationships: []
      }
      worker_status: {
        Row: {
          heartbeat_at: string
          name: string
        }
        Insert: {
          heartbeat_at: string
          name: string
        }
        Update: {
          heartbeat_at?: string
          name?: string
        }
        Relationships: []
      }
    }
    Views: {
      collection_cards: {
        Row: {
          card_id: number | null
          quantity: number | null
          user_id: string | null
        }
        Relationships: [
          {
            foreignKeyName: "collection_items_card_id_fkey"
            columns: ["card_id"]
            isOneToOne: false
            referencedRelation: "cards"
            referencedColumns: ["id"]
          },
        ]
      }
      functional_tags: {
        Row: {
          tag_id: string | null
        }
        Relationships: []
      }
      functional_tags_all: {
        Row: {
          tag_id: string | null
        }
        Relationships: []
      }
    }
    Functions: {
      account_last_seen_at: {
        Args: {
          p_last_journey_at: string
          p_last_sign_in_at: string
          p_user_id: string
        }
        Returns: string
      }
      add_my_tours_seen: { Args: { p_ids: string[] }; Returns: undefined }
      admin_alerts_claim_digest: { Args: never; Returns: boolean }
      admin_alerts_collect: {
        Args: never
        Returns: {
          detail: Json
          happened_at: string
          kind: string
          ref: string
          title: string
        }[]
      }
      admin_alerts_digest: { Args: never; Returns: Json }
      admin_alerts_recipients: { Args: never; Returns: string[] }
      admin_alerts_release: {
        Args: { p_kinds: string[]; p_refs: string[] }
        Returns: number
      }
      admin_buy_counts: { Args: { p_days?: number }; Returns: Json }
      admin_crawl_overview: {
        Args: never
        Returns: {
          claim: string
          claimed_at: string
          decks: number
          disabled: boolean
          disabled_reason: string
          last_fetched_at: string
          last_run_commanders_visited: number
          last_run_decks_written: number
          last_run_error: string
          last_run_finished_at: string
          last_run_id: number
          last_run_progress_at: string
          last_run_skipped_malformed: number
          last_run_started_at: string
          last_run_state: string
          last_run_throttles: number
          probe_ok_at: string
          running_run_id: number
          source: string
        }[]
      }
      admin_crawl_runs: { Args: { p_days?: number }; Returns: Json }
      admin_crawled_deck_cards: {
        Args: { p_deck_id: number }
        Returns: {
          name: string
          oracle_id: string
          quantity: number
          type_line: string
        }[]
      }
      admin_daily_trends: {
        Args: { p_days?: number; p_mode?: string }
        Returns: Json
      }
      admin_deck_cards: { Args: { p_deck_id: string }; Returns: Json }
      admin_delete_user: { Args: { p_user_id: string }; Returns: undefined }
      admin_enable_source: { Args: { p_source: string }; Returns: boolean }
      admin_error_areas: {
        Args: never
        Returns: {
          area: string
          muted: boolean
          open_count: number
        }[]
      }
      admin_error_ticket_events: {
        Args: { p_ticket_id: number }
        Returns: {
          detail: Json
          id: number
          message: string
          occurred_at: string
          page_path: string
          user_id: string
        }[]
      }
      admin_feedback_report_replies: {
        Args: { p_report_ids: number[] }
        Returns: {
          created_at: string
          failure: string
          id: number
          message: string
          report_id: number
          status: string
        }[]
      }
      admin_finish_feedback_reply: {
        Args: {
          p_failure?: string
          p_provider_message_id?: string
          p_reply_id: number
          p_sent: boolean
        }
        Returns: undefined
      }
      admin_game_changers: { Args: never; Returns: Json }
      admin_get_settings: { Args: never; Returns: Json }
      admin_hide_deck: { Args: { p_deck_id: string }; Returns: undefined }
      admin_latest_sync_runs: {
        Args: never
        Returns: {
          error: string
          finished_at: string
          heartbeat_at: string
          id: number
          job: string
          metrics: Json
          rows_changed: number
          rows_read: number
          source_updated_at: string
          source_uri: string
          started_at: string
          status: string
          worker_id: string
        }[]
      }
      admin_list_audit_log: {
        Args: {
          p_action?: string
          p_before_id?: number
          p_limit?: number
          p_user_id?: string
        }
        Returns: {
          action: string
          actor: string
          actor_email: string
          created_at: string
          id: number
          payload: Json
          target_email: string
          target_user: string
        }[]
      }
      admin_list_crawled_decks: {
        Args: {
          p_limit?: number
          p_offset?: number
          p_search?: string
          p_source?: string
        }
        Returns: {
          commander_names: string[]
          content_hash: string
          deck_size: number
          distinct_cards: number
          fetched_at: string
          has_more: boolean
          id: number
          last_updated_at: string
          listed_updated_at: string
          source: string
          source_deck_id: string
        }[]
      }
      admin_list_decks: {
        Args: {
          p_ascending?: boolean
          p_limit?: number
          p_offset?: number
          p_search?: string
          p_sort?: string
          p_visibility?: string
        }
        Returns: {
          bracket: number
          card_count: number
          code: string
          commander_1: number
          commander_2: number
          created_at: string
          id: string
          is_built: boolean
          is_public: boolean
          name: string
          owner_email: string
          owner_name: string
          total_count: number
          updated_at: string
          user_id: string
        }[]
      }
      admin_list_error_mutes: {
        Args: never
        Returns: {
          area: string
          code: string
          created_at: string
          created_by_email: string
          id: number
          open_count: number
        }[]
      }
      admin_list_error_tickets: {
        Args: {
          p_area?: string
          p_level?: string
          p_limit?: number
          p_muted?: string
          p_offset?: number
          p_open_only?: boolean
          p_origin?: string
          p_sort?: string
          p_source?: string
        }
        Returns: {
          accounts: number
          area: string
          code: string
          first_seen_at: string
          id: number
          last_hour: number
          last_seen_at: string
          level: string
          message: string
          muted: boolean
          occurrences: number
          origin: string
          page_path: string
          recurrence_of: number
          resolved_at: string
          source: string
          total_count: number
        }[]
      }
      admin_list_feedback_reports: {
        Args: { p_limit?: number; p_offset?: number; p_open_only?: boolean }
        Returns: {
          created_at: string
          id: number
          message: string
          page_path: string
          resolved_at: string
          total_count: number
        }[]
      }
      admin_list_sync_runs: {
        Args: {
          p_ascending?: boolean
          p_job?: string
          p_limit?: number
          p_offset?: number
          p_run_id?: number
          p_status?: string
        }
        Returns: {
          error: string
          finished_at: string
          heartbeat_at: string
          id: number
          job: string
          metrics: Json
          rows_changed: number
          rows_read: number
          source_updated_at: string
          source_uri: string
          started_at: string
          status: string
          total_count: number
          worker_id: string
        }[]
      }
      admin_list_tags: {
        Args: {
          p_ascending?: boolean
          p_disabled_only?: boolean
          p_functional_only?: boolean
          p_limit?: number
          p_offset?: number
          p_search?: string
          p_sort?: string
          p_tag_id?: string
        }
        Returns: {
          card_count: number
          description: string
          disabled: boolean
          disabled_at: string
          disabled_by_email: string
          disabled_reason: string
          id: string
          idf: number
          is_functional: boolean
          label: string
          slug: string
          total_count: number
        }[]
      }
      admin_list_users: {
        Args: {
          p_admins_only?: boolean
          p_ascending?: boolean
          p_banned_only?: boolean
          p_limit?: number
          p_offset?: number
          p_search?: string
          p_sort?: string
          p_user_id?: string
        }
        Returns: {
          admin_note: string
          admin_since: string
          banned_until: string
          cards_judged: number
          collection_count: number
          collection_shared: boolean
          copies_owned: number
          created_at: string
          deck_count: number
          display_name: string
          email: string
          email_confirmed_at: string
          error_count: number
          id: string
          is_admin: boolean
          journey_count: number
          journeys_built: number
          journeys_pasted: number
          last_import_at: string
          last_seen_at: string
          private_deck_count: number
          total_count: number
        }[]
      }
      admin_mute_errors: {
        Args: { p_area: string; p_code?: string }
        Returns: number
      }
      admin_open_counts: { Args: never; Returns: Json }
      admin_open_feedback_report_count: { Args: never; Returns: number }
      admin_rec_accept_rates: {
        Args: { p_days?: number; p_max_position?: number; p_mode?: string }
        Returns: {
          accepted: number
          declined: number
          mode: string
          position: number
          shown: number
        }[]
      }
      admin_rename_deck: {
        Args: { p_deck_id: string; p_name: string }
        Returns: string
      }
      admin_report_error_tickets: {
        Args: { p_report_id: number }
        Returns: Json
      }
      admin_request_worker_run: { Args: { p_duty: string }; Returns: Json }
      admin_resolve_error_tickets: {
        Args: { p_ids: number[] }
        Returns: number
      }
      admin_service_health: { Args: { p_hours?: number }; Returns: Json }
      admin_set_config: {
        Args: { p_expected: Json; p_key: string; p_value: Json }
        Returns: string
      }
      admin_set_display_name: {
        Args: { p_display_name: string; p_user_id: string }
        Returns: undefined
      }
      admin_set_error_ticket_resolved: {
        Args: { p_id: number; p_resolved: boolean }
        Returns: undefined
      }
      admin_set_feedback_report_resolved: {
        Args: { p_id: number; p_resolved: boolean }
        Returns: undefined
      }
      admin_set_game_changer: {
        Args: { p_card_id: number; p_category?: string }
        Returns: boolean
      }
      admin_set_platform_admin: {
        Args: { p_is_admin: boolean; p_note?: string; p_user_id: string }
        Returns: undefined
      }
      admin_set_site_alert: {
        Args: { p_level: string; p_text: string }
        Returns: Json
      }
      admin_set_tag_disabled: {
        Args: { p_disabled: boolean; p_reason?: string; p_tag_id: string }
        Returns: undefined
      }
      admin_set_topdeck_counted: { Args: { p_counted: boolean }; Returns: Json }
      admin_set_user_banned: {
        Args: { p_banned: boolean; p_user_id: string }
        Returns: undefined
      }
      admin_settings_paths: {
        Args: never
        Returns: {
          path: string[]
          row_key: string
          setting: string
        }[]
      }
      admin_site_stats: { Args: never; Returns: Json }
      admin_start_feedback_reply: {
        Args: { p_message: string; p_report_id: number }
        Returns: {
          reply_id: number
          report_created_at: string
          report_message: string
          report_page_path: string
        }[]
      }
      admin_step_counts: { Args: { p_days?: number }; Returns: Json }
      admin_topdeck_overview: { Args: never; Returns: Json }
      admin_unmute_errors: { Args: { p_id: number }; Returns: undefined }
      admin_user_collection: { Args: { p_user_id: string }; Returns: Json }
      admin_user_collection_items: {
        Args: {
          p_ascending?: boolean
          p_limit?: number
          p_offset?: number
          p_search?: string
          p_sort?: string
          p_user_id: string
        }
        Returns: Json
      }
      admin_user_decks: { Args: { p_user_id: string }; Returns: Json }
      admin_weekly_builders: { Args: { p_weeks?: number }; Returns: Json }
      admin_worker_schedule: { Args: never; Returns: Json }
      apply_game_changers: { Args: never; Returns: number }
      bracket_cards: { Args: never; Returns: Json }
      bracket_power_rates: { Args: never; Returns: Json }
      card_category: { Args: { p_type_line: string }; Returns: string }
      card_functional_tags: {
        Args: { p_card_id: number }
        Returns: {
          depth: number
          label: string
          slug: string
          tag_id: string
        }[]
      }
      card_top_commanders: {
        Args: { p_card_id: number; p_limit?: number; p_min_decks: number }
        Returns: {
          commander_1: number
          commander_2: number
          commander_key_id: number
          decks_with: number
          eligible_decks: number
          slug: string
        }[]
      }
      card_types: { Args: { p_type_line: string }; Returns: string[] }
      cards_functional_tags: {
        Args: { p_card_ids: number[] }
        Returns: {
          card_id: number
          depth: number
          label: string
          slug: string
          tag_id: string
        }[]
      }
      cast_swap_vote: {
        Args: {
          p_commander_ids?: number[]
          p_commander_key_id?: number
          p_matched_tag_ids?: string[]
          p_position?: number
          p_replacement: number
          p_session_id?: string
          p_shown_card_ids?: number[]
          p_source?: string
          p_target: number
          p_value: number
          p_visitor_key: string
        }
        Returns: Json
      }
      catalog_epoch: { Args: never; Returns: string }
      clean_deck_name: {
        Args: { p_max: number; p_name: string }
        Returns: string
      }
      collection_entries_of: { Args: { p_user_id: string }; Returns: Json }
      collection_share_status: { Args: { p_code: string }; Returns: string }
      collection_shown_printings: {
        Args: { p_card_ids: number[]; p_user_id: string }
        Returns: {
          card_id: number
          printing_id: string
        }[]
      }
      collection_tokens_of: { Args: { p_user_id: string }; Returns: Json }
      commander_collector_online: { Args: never; Returns: boolean }
      commander_request_config: { Args: never; Returns: Json }
      commander_request_json: {
        Args: {
          p_client_key: string
          r: Database["public"]["Tables"]["commander_requests"]["Row"]
        }
        Returns: Json
      }
      commander_request_recent: {
        Args: { p_card_id: number }
        Returns: {
          client_key: string | null
          commander_card_id: number
          created_at: string
          decks_collected: number
          decks_listed: number | null
          decks_target: number
          error: string | null
          finished_at: string | null
          heartbeat_at: string | null
          id: number
          started_at: string | null
          status: Database["public"]["Enums"]["commander_request_status"]
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "commander_requests"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      commit_collection_import: { Args: { p_import_id: number }; Returns: Json }
      copy_deck: {
        Args: { p_built?: boolean; p_deck_id: string }
        Returns: {
          code: string
          id: string
        }[]
      }
      crawl_claim: {
        Args: {
          p_client_id: string
          p_run_id: number
          p_source: string
          p_stale_after_seconds: number
        }
        Returns: Json
      }
      crawl_close_stale_runs: {
        Args: { p_source: string; p_stale_after_seconds: number }
        Returns: number
      }
      crawl_create_run: { Args: { p_source: string }; Returns: number }
      crawl_deck_versions: {
        Args: { p_ids: string[]; p_source: string }
        Returns: Json
      }
      crawl_disable: {
        Args: { p_reason: string; p_source: string }
        Returns: undefined
      }
      crawl_finish_commander: {
        Args: {
          p_card_id: number
          p_result: Json
          p_run_id: number
          p_source: string
        }
        Returns: undefined
      }
      crawl_finish_run: {
        Args: { p_run_id: number; p_summary: Json }
        Returns: undefined
      }
      crawl_ineligible_decks: {
        Args: { p_ids: string[]; p_source: string }
        Returns: Json
      }
      crawl_next_commanders: {
        Args: { p_limit: number; p_run_id: number; p_source: string }
        Returns: Json
      }
      crawl_probe_ok: { Args: { p_source: string }; Returns: undefined }
      crawl_release: {
        Args: { p_run_id: number; p_source: string }
        Returns: boolean
      }
      crawl_run_progress: {
        Args: { p_run_id: number; p_summary: Json }
        Returns: undefined
      }
      crawl_seed_commanders: { Args: { p_source: string }; Returns: number }
      crawl_set_cursor: {
        Args: { p_last_deck_id: string; p_source: string }
        Returns: undefined
      }
      crawl_set_ineligible: {
        Args: {
          p_deck_id: string
          p_listed_updated_at: string
          p_reason: string
          p_source: string
        }
        Returns: undefined
      }
      crawl_state: { Args: { p_source: string }; Returns: Json }
      crawl_upsert_decks: {
        Args: { p_rows: Json; p_source: string }
        Returns: Json
      }
      crawl_used_today: { Args: { p_source: string }; Returns: number }
      create_deck: {
        Args: {
          p_bracket?: number
          p_budget?: Json
          p_cards?: Json
          p_competitive?: boolean
          p_deck_id: string
          p_is_public: boolean
          p_name?: string
          p_stat_choices?: Json
        }
        Returns: string
      }
      deck_build_info: { Args: { p_deck_id: string }; Returns: Json }
      deck_ease_payload: {
        Args: { p_deck: number[]; p_key: number; p_mask: number }
        Returns: Json
      }
      deck_public_locked: { Args: { p_deck_id: string }; Returns: boolean }
      delete_my_account: { Args: never; Returns: undefined }
      duplicate_deck: {
        Args: { p_deck_id: string; p_name?: string }
        Returns: string
      }
      error_ticket_muted: {
        Args: { p_area: string; p_code: string }
        Returns: boolean
      }
      feedback_report_recipient: {
        Args: { p_report_id: number }
        Returns: string
      }
      get_commander_request: {
        Args: { p_card_id: number; p_client_key: string }
        Returns: Json
      }
      get_commander_request_status: {
        Args: { p_client_key: string; p_request_id: number }
        Returns: Json
      }
      get_public_config: { Args: { p_key: string }; Returns: Json }
      hit_rate_limit: {
        Args: { p_bucket: string; p_visitor: string }
        Returns: number
      }
      home_showcase: { Args: { p_days?: number }; Returns: Json }
      is_platform_admin: { Args: { p_user?: string }; Returns: boolean }
      log_error_event: {
        Args: {
          p_area: string
          p_code?: string
          p_detail?: Json
          p_fingerprint: string
          p_level: string
          p_message: string
          p_origin?: string
          p_page_path?: string
          p_skipped?: number
          p_source: string
          p_user_id?: string
        }
        Returns: number
      }
      my_affiliate_preferred: { Args: never; Returns: string }
      my_card_availability: { Args: { p_deck_id?: string }; Returns: Json }
      my_collection_art: { Args: never; Returns: Json }
      my_collection_entries: { Args: never; Returns: Json }
      my_collection_sharing: { Args: never; Returns: Json }
      my_collection_tokens: { Args: never; Returns: Json }
      my_collection_totals: { Args: never; Returns: Json }
      my_deck_budget: { Args: { p_deck_id: string }; Returns: Json }
      my_owned_card_ids: { Args: never; Returns: number[] }
      new_deck_code: { Args: never; Returns: string }
      precompute_substitutes: {
        Args: { p_depth: number; p_target: number }
        Returns: {
          card_id: number
          is_functional_twin: boolean
          tag_similarity: number
        }[]
      }
      prices_checked_at: { Args: never; Returns: string }
      rebuild_tag_closure: { Args: never; Returns: undefined }
      rec_functional_tag_count: { Args: { p_card_id: number }; Returns: number }
      rec_latency_buckets: { Args: never; Returns: number[] }
      record_buy_press: {
        Args: { p_placement: string; p_signed_in: boolean; p_store: string }
        Returns: undefined
      }
      record_journey_start: {
        Args: { p_kind: string; p_user_id?: string }
        Returns: undefined
      }
      record_rec_event: {
        Args: {
          p_batch_id: string
          p_bracket?: number
          p_card_ids: number[]
          p_collection?: string
          p_commander_ids?: number[]
          p_components?: Json
          p_kind: string
          p_mode: string
          p_position?: number
          p_target_card_id?: number
          p_user_id?: string
          p_visitor_key: string
        }
        Returns: undefined
      }
      record_rec_latency: {
        Args: {
          p_gave_up?: boolean
          p_ms: number
          p_ok?: boolean
          p_route: string
        }
        Returns: undefined
      }
      record_step: {
        Args: {
          p_from_discovery: boolean
          p_signed_in: boolean
          p_step: string
        }
        Returns: undefined
      }
      rename_deck: {
        Args: { p_deck_id: string; p_name: string }
        Returns: undefined
      }
      request_commander_decks: {
        Args: { p_card_id: number; p_client_key: string }
        Returns: Json
      }
      require_platform_admin: { Args: never; Returns: string }
      resolve_card_names: {
        Args: { p_names: string[] }
        Returns: {
          card_id: number
          input: string
          rank: number
          score: number
          via: string
        }[]
      }
      resolve_collection_rows: {
        Args: { p_rows: Json }
        Returns: {
          card_id: number
          finishes: string[]
          lang: string
          printing_id: string
          row_no: number
          set_code: string
          via: string
        }[]
      }
      save_collection_rows: {
        Args: { p_import_id: number; p_rows: Json }
        Returns: number
      }
      save_deck: {
        Args: {
          p_bracket?: number
          p_budget?: Json
          p_cards?: Json
          p_competitive?: boolean
          p_deck_id?: string
          p_name?: string
          p_stat_choices?: Json
        }
        Returns: string
      }
      save_deck_original: {
        Args: { p_cards: Json; p_deck_id: string }
        Returns: boolean
      }
      search_card_ids: {
        Args: { p_store?: string; p_tree: Json }
        Returns: number[]
      }
      search_cards: {
        Args: { p_commander_only?: boolean; p_limit?: number; p_query: string }
        Returns: {
          card_id: number
        }[]
      }
      search_cards_filtered: {
        Args: {
          p_card_types?: string[]
          p_commander_only?: boolean
          p_identity_mask?: number
          p_limit?: number
          p_mana_value_top?: number
          p_mana_values?: number[]
          p_offset?: number
          p_owned_ids?: number[]
          p_query?: string
          p_sort?: string
        }
        Returns: {
          card_id: number
        }[]
      }
      search_cards_query: {
        Args: {
          p_card_types?: string[]
          p_commander_only?: boolean
          p_identity_mask?: number
          p_legal_only?: boolean
          p_limit?: number
          p_mana_value_top?: number
          p_mana_values?: number[]
          p_offset?: number
          p_owned_ids?: number[]
          p_sort?: string
          p_store?: string
          p_tree: Json
        }
        Returns: {
          card_id: number
          has_commander_page: boolean
          total: number
        }[]
      }
      search_filter_sql: {
        Args: {
          p_depth: number
          p_node: Json
          p_nodes: number
          p_printing: boolean
          p_values: string[]
        }
        Returns: Record<string, unknown>
      }
      search_from_sql: { Args: { p_clause: string }; Returns: string }
      search_stat_number: { Args: { p_value: string }; Returns: number }
      serving_add_pool: {
        Args: {
          p_allow_game_changers: boolean
          p_commander_ids: number[]
          p_exclude: number[]
          p_limit?: number
          p_mode?: string
          p_owned?: number[]
        }
        Returns: {
          card: Database["public"]["CompositeTypes"]["serving_card"]
          pool: string
          position: number
        }[]
      }
      serving_baseline_pool: {
        Args: {
          p_allow_game_changers: boolean
          p_exclude: number[]
          p_identity_mask: number
          p_limit: number
          p_owned: number[]
        }
        Returns: {
          card_id: number
          position: number
        }[]
      }
      serving_build_part: {
        Args: {
          p_allow_game_changers?: boolean
          p_basic_names?: string[]
          p_card_ids?: number[]
          p_commander_ids: number[]
          p_exclude?: number[]
          p_limit?: number
          p_owned?: number[]
          p_part: string
        }
        Returns: Json
      }
      serving_build_pool: {
        Args: {
          p_allow_game_changers: boolean
          p_basic_names: string[]
          p_card_ids: number[]
          p_commander_ids: number[]
          p_exclude: number[]
          p_grade?: boolean
          p_limit?: number
          p_owned?: number[]
        }
        Returns: Json
      }
      serving_cards: {
        Args: { p_card_ids: number[]; p_commander_ids: number[] }
        Returns: Database["public"]["CompositeTypes"]["serving_card"][]
        SetofOptions: {
          from: "*"
          to: "serving_card"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      serving_collection_commander_count: {
        Args: { p_owned: number[] }
        Returns: number
      }
      serving_collection_commanders: {
        Args: { p_owned: number[]; p_part?: number; p_parts?: number }
        Returns: Json
      }
      serving_commander_matches: {
        Args: {
          p_key_ids: number[]
          p_owned: number[]
          p_popular?: number
          p_signature?: number
        }
        Returns: Json
      }
      serving_commander_pool: {
        Args: {
          p_allow_game_changers: boolean
          p_commander_1: number
          p_commander_2: number
          p_exclude: number[]
          p_identity_mask: number
          p_limit: number
          p_owned: number[]
        }
        Returns: {
          card_id: number
          position: number
        }[]
      }
      serving_commander_profile: {
        Args: { p_commander_ids: number[] }
        Returns: Json
      }
      serving_deck_affinity: {
        Args: {
          p_allow_game_changers?: boolean
          p_card_ids: number[]
          p_commander_ids: number[]
          p_exclude?: number[]
          p_neighbours?: number
        }
        Returns: Json
      }
      serving_deck_combos: {
        Args: {
          p_allow_game_changers?: boolean
          p_card_ids: number[]
          p_commander_ids: number[]
          p_exclude?: number[]
          p_limit?: number
          p_near?: boolean
        }
        Returns: {
          card: Database["public"]["CompositeTypes"]["serving_card"]
          contextual_results: string[]
          min_bracket: number
          missing: number
          notable_setup: boolean
          pieces: number[]
          results: string[]
          template_names: string[]
          variant_id: string
        }[]
      }
      serving_grade_globals: { Args: never; Returns: Json }
      serving_grade_inputs: {
        Args: { p_card_ids: number[]; p_commander_ids: number[] }
        Returns: Json
      }
      serving_partner_pool: {
        Args: {
          p_allow_game_changers: boolean
          p_commander_1: number
          p_commander_2: number
          p_exclude: number[]
          p_identity_mask: number
          p_limit: number
          p_owned: number[]
        }
        Returns: {
          card_id: number
          position: number
        }[]
      }
      serving_store_price_map: {
        Args: { p_store: string }
        Returns: {
          as_of: string
          cents: number[]
          ids: number[]
        }[]
      }
      serving_store_prices: { Args: { p_card_ids: number[] }; Returns: Json }
      serving_swap_candidates: {
        Args: {
          p_allow_game_changers: boolean
          p_commander_ids: number[]
          p_exclude: number[]
          p_identity_mask?: number
          p_limit?: number
          p_owned?: number[]
          p_target: number
        }
        Returns: {
          card: Database["public"]["CompositeTypes"]["serving_card"]
          is_functional_twin: boolean
          match_tags: Json
          matches: Json
          rung: number
          staple_score: number
          tag_similarity: number
        }[]
      }
      serving_swap_matches: {
        Args: { p_cards: number[]; p_rungs: number[]; p_targets: number[] }
        Returns: Json
      }
      serving_swap_pools: {
        Args: {
          p_allow_game_changers: boolean
          p_commander_ids: number[]
          p_exclude: number[]
          p_limit?: number
          p_owned?: number[]
          p_targets: number[]
        }
        Returns: Json
      }
      serving_swap_ranks: {
        Args: {
          p_allow_game_changers: boolean
          p_commander_ids: number[]
          p_exclude: number[]
          p_limit?: number
          p_owned?: number[]
          p_targets: number[]
        }
        Returns: Json
      }
      set_collection_card_quantity: {
        Args: { p_card_id: number; p_quantity: number }
        Returns: number
      }
      set_collection_printing_choice: {
        Args: { p_card_id: number; p_finish: string; p_printing_id: string }
        Returns: undefined
      }
      set_collection_sharing: { Args: { p_shared: boolean }; Returns: Json }
      set_deck_built: {
        Args: { p_deck_id: string; p_is_built: boolean }
        Returns: undefined
      }
      set_deck_visibility: {
        Args: { p_deck_id: string; p_is_public: boolean }
        Returns: undefined
      }
      set_my_affiliate_preferred: {
        Args: { p_store: string }
        Returns: undefined
      }
      set_my_collection_art: {
        Args: { p_card_id: number; p_printing_id: string }
        Returns: undefined
      }
      set_my_tours_on: { Args: { p_on: boolean }; Returns: undefined }
      shared_collection: { Args: { p_code: string }; Returns: Json }
      start_collection_import: {
        Args: { p_mode: string; p_source_app: string }
        Returns: number
      }
      submit_feedback_report: {
        Args: { p_message: string; p_page_path: string }
        Returns: number
      }
      typical_deck_profile: { Args: never; Returns: Json }
    }
    Enums: {
      commander_request_status:
        | "queued"
        | "checking"
        | "collecting"
        | "aggregating"
        | "done"
        | "not_enough_decks"
        | "failed"
      deck_source: "archidekt" | "moxfield" | "user" | "precon"
      sync_job:
        | "scryfall_catalog"
        | "oracle_tags"
        | "archidekt_crawl"
        | "corpus_aggregate"
        | "precon_import"
        | "vote_aggregate"
        | "scryfall_printings"
        | "edhrec_stats"
        | "spellbook_combos"
        | "corpus_collate"
        | "edhrec_pages"
        | "precompute_commanders"
        | "precompute_baseline"
        | "precompute_scores"
        | "precompute_substitutes"
        | "precompute_roles"
        | "precompute_combos"
        | "precompute_pairs"
        | "precompute_global_pairs"
        | "topdeck_entries"
        | "precompute_ease"
        | "precompute_grade"
        | "manapool_prices"
        | "cardkingdom_prices"
        | "mtgjson_precons"
      sync_status:
        | "running"
        | "succeeded"
        | "skipped_unchanged"
        | "failed"
        | "failed_sanity"
        | "abandoned"
    }
    CompositeTypes: {
      serving_card: {
        card_id: number | null
        oracle_id: string | null
        name: string | null
        slug: string | null
        mana_value: number | null
        mana_cost: string | null
        type_line: string | null
        color_identity: number | null
        images: Json | null
        game_changer: boolean | null
        released_at: string | null
        reference_price_usd: number | null
        reference_price_finish: string | null
        prices_as_of: string | null
        legal_commander: string | null
        can_be_commander: boolean | null
        partner_kind: string | null
        partner_qualifier: string | null
        copy_limit: number | null
        is_basic_land: boolean | null
        artist: string | null
        keywords: string[] | null
        release_month: string | null
        baseline_rate: number | null
        baseline_decks_with: number | null
        baseline_eligible_decks: number | null
        decks_with: number | null
        commander_decks: number | null
        partner_decks_with: number | null
        partner_too_early: number | null
        role_ids: string[] | null
        prior_rate: number | null
        prior_decks: number | null
        edhrec_floor: number | null
        edhrec_decks: number | null
        own_decks_with: number | null
        own_too_early: number | null
        produced_mana: string[] | null
        fetchable_mana: string[] | null
        fetchable_basic_only: boolean | null
        layout: string | null
        staple_score: number | null
        band_decks_with: number[] | null
        global_band_decks_with: number[] | null
      }
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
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
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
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
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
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
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      commander_request_status: [
        "queued",
        "checking",
        "collecting",
        "aggregating",
        "done",
        "not_enough_decks",
        "failed",
      ],
      deck_source: ["archidekt", "moxfield", "user", "precon"],
      sync_job: [
        "scryfall_catalog",
        "oracle_tags",
        "archidekt_crawl",
        "corpus_aggregate",
        "precon_import",
        "vote_aggregate",
        "scryfall_printings",
        "edhrec_stats",
        "spellbook_combos",
        "corpus_collate",
        "edhrec_pages",
        "precompute_commanders",
        "precompute_baseline",
        "precompute_scores",
        "precompute_substitutes",
        "precompute_roles",
        "precompute_combos",
        "precompute_pairs",
        "precompute_global_pairs",
        "topdeck_entries",
        "precompute_ease",
        "precompute_grade",
        "manapool_prices",
        "cardkingdom_prices",
        "mtgjson_precons",
      ],
      sync_status: [
        "running",
        "succeeded",
        "skipped_unchanged",
        "failed",
        "failed_sanity",
        "abandoned",
      ],
    },
  },
} as const

