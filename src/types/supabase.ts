export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export interface Database {
  public: {
    Tables: {
      users: {
        Row: {
          id: string;
          email: string;
          full_name: string | null;
          avatar_url: string | null;
          created_at: string;
        };
        Insert: {
          id: string;
          email: string;
          full_name?: string | null;
          avatar_url?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          email?: string;
          full_name?: string | null;
          avatar_url?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      teams: {
        Row: {
          id: string;
          name: string;
          owner_id: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          owner_id: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          owner_id?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      team_members: {
        Row: {
          team_id: string;
          user_id: string;
          role: "owner" | "member";
          joined_at: string;
        };
        Insert: {
          team_id: string;
          user_id: string;
          role?: "owner" | "member";
          joined_at?: string;
        };
        Update: {
          team_id?: string;
          user_id?: string;
          role?: "owner" | "member";
          joined_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "team_members_team_id_fkey";
            columns: ["team_id"];
            isOneToOne: false;
            referencedRelation: "teams";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "team_members_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
        ];
      };
      retros: {
        Row: {
          id: string;
          team_id: string;
          name: string;
          template_type: string;
          config: Json;
          phase: "lobby" | "review" | "write" | "group" | "vote" | "discuss" | "summary";
          created_by: string | null;
          moderator_id: string | null;
          created_at: string;
          current_discussion_card_id: string | null;
          archived_at: string | null;
          phase_started_at: string | null;
          /** How often each word was chosen in the lobby (090); only the database writes it. */
          words?: Json | null;
        };
        Insert: {
          id?: string;
          team_id: string;
          name: string;
          template_type: string;
          config?: Json;
          phase?: "lobby" | "review" | "write" | "group" | "vote" | "discuss" | "summary";
          created_by?: string | null;
          moderator_id?: string | null;
          created_at?: string;
          current_discussion_card_id?: string | null;
          archived_at?: string | null;
          phase_started_at?: string | null;
        };
        Update: {
          id?: string;
          team_id?: string;
          name?: string;
          template_type?: string;
          config?: Json;
          phase?: "lobby" | "review" | "write" | "group" | "vote" | "discuss" | "summary";
          created_by?: string | null;
          moderator_id?: string | null;
          created_at?: string;
          current_discussion_card_id?: string | null;
          archived_at?: string | null;
          phase_started_at?: string | null;
        };
        Relationships: [];
      };
      retro_participants: {
        Row: {
          id: string;
          retro_id: string;
          user_id: string | null;
          guest_name: string | null;
          guest_id: string | null;
          joined_at: string;
          online: boolean;
        };
        Insert: {
          id?: string;
          retro_id: string;
          user_id?: string | null;
          guest_name?: string | null;
          guest_id?: string | null;
          joined_at?: string;
          online?: boolean;
        };
        Update: {
          id?: string;
          retro_id?: string;
          user_id?: string | null;
          guest_name?: string | null;
          guest_id?: string | null;
          joined_at?: string;
          online?: boolean;
        };
        Relationships: [];
      };
      retro_cards: {
        Row: {
          id: string;
          retro_id: string;
          author_id: string | null;
          participant_id: string | null;
          content: string;
          column_name: string;
          group_id: string | null;
          author_revealed: boolean;
          created_at: string;
          /** Null while it is hidden, missing on a database without migration 077. */
          theme?: string | null;
          /** The same for these, with migration 086. */
          effect?: string | null;
          sticker?: string | null;
          kind?: string | null;
          /** How many said "Same here", and the number that orders the totals. */
          same_here?: number;
          same_rev?: number;
          /** Whether the viewer did: only board_cards_styled() says so. */
          same_mine?: boolean;
          /** An author who shows their name in this discussion. */
          shown_author?: string | null;
        };
        Insert: {
          id?: string;
          retro_id: string;
          author_id?: string | null;
          participant_id?: string | null;
          content: string;
          column_name: string;
          group_id?: string | null;
          author_revealed?: boolean;
          created_at?: string;
          theme?: string;
          effect?: string;
          sticker?: string;
          kind?: string;
        };
        Update: {
          id?: string;
          retro_id?: string;
          author_id?: string | null;
          participant_id?: string | null;
          content?: string;
          column_name?: string;
          group_id?: string | null;
          author_revealed?: boolean;
          created_at?: string;
        };
        Relationships: [];
      };
      retro_groups: {
        Row: {
          id: string;
          retro_id: string;
          name: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          retro_id: string;
          name: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          retro_id?: string;
          name?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      retro_votes: {
        Row: {
          id: string;
          retro_id: string;
          card_id: string;
          participant_id: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          retro_id: string;
          card_id: string;
          participant_id?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          retro_id?: string;
          card_id?: string;
          participant_id?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      action_items: {
        Row: {
          id: string;
          retro_id: string;
          content: string;
          owner_id: string | null;
          assigned_to_user_id: string | null;
          due_date: string | null;
          created_by: string | null;
          completed: boolean;
          created_at: string;
          card_id: string | null;
          carried_over_from: string | null;
          resolution: "done" | "carried" | "dropped" | null;
          resolved_at: string | null;
        };
        Insert: {
          id?: string;
          retro_id: string;
          content: string;
          owner_id?: string | null;
          assigned_to_user_id?: string | null;
          due_date?: string | null;
          created_by?: string | null;
          completed?: boolean;
          created_at?: string;
          card_id?: string | null;
          carried_over_from?: string | null;
        };
        Update: {
          id?: string;
          retro_id?: string;
          content?: string;
          owner_id?: string | null;
          assigned_to_user_id?: string | null;
          due_date?: string | null;
          created_by?: string | null;
          completed?: boolean;
          created_at?: string;
          card_id?: string | null;
          carried_over_from?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: "action_items_retro_id_fkey";
            columns: ["retro_id"];
            isOneToOne: false;
            referencedRelation: "retros";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "action_items_assigned_to_user_id_fkey";
            columns: ["assigned_to_user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "action_items_card_id_fkey";
            columns: ["card_id"];
            isOneToOne: false;
            referencedRelation: "retro_cards";
            referencedColumns: ["id"];
          },
        ];
      };
      invite_links: {
        Row: {
          id: string;
          team_id: string;
          token: string;
          expires_at: string | null;
          created_by: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          team_id: string;
          token: string;
          expires_at?: string | null;
          created_by?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          team_id?: string;
          token?: string;
          expires_at?: string | null;
          created_by?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      retro_templates: {
        Row: {
          id: string;
          team_id: string;
          name: string;
          columns: Json;
          created_by: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          team_id: string;
          name: string;
          columns: Json;
          created_by?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          team_id?: string;
          name?: string;
          columns?: Json;
          created_by?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      notification_settings: {
        Row: { user_id: string; enabled: boolean; prompt_dismissed_at: string | null; tested_at: string | null };
        Insert: { user_id: string; enabled?: boolean; prompt_dismissed_at?: string | null };
        Update: { user_id?: string; enabled?: boolean; prompt_dismissed_at?: string | null };
        Relationships: [];
      };
      team_notification_mutes: {
        Row: { user_id: string; team_id: string };
        Insert: { user_id: string; team_id: string };
        Update: { user_id?: string; team_id?: string };
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      board_cards: {
        Args: { p_retro_id: string };
        Returns: Database["public"]["Tables"]["retro_cards"]["Row"][];
      };
      /** The same, with the designs (077). */
      board_cards_themed: {
        Args: { p_retro_id: string };
        Returns: Database["public"]["Tables"]["retro_cards"]["Row"][];
      };
      playful_offers: { Args: Record<string, never>; Returns: string[] };
      playful_state: { Args: { p_retro_id: string; p_parts?: string[]; p_card_ids?: string[] }; Returns: Json };
      set_card_theme: { Args: { p_card_id: string; p_theme: string }; Returns: string };
      save_card: {
        Args: { p_card_id: string; p_content?: string; p_theme?: string; p_effect?: string; p_sticker?: string; p_kind?: string };
        Returns: Json;
      };
      set_same_here: { Args: { p_card_id: string; p_on: boolean }; Returns: Json };
      publish_same_here: { Args: { p_retro_id: string }; Returns: number };
      reveal_myself: { Args: { p_card_id: string; p_visit: string }; Returns: string };
      choose_word: { Args: { p_retro_id: string; p_word: string }; Returns: Json };
      publish_words: { Args: { p_retro_id: string }; Returns: boolean };
      volunteer_for_action: { Args: { p_item_id: string }; Returns: Json };
      retro_mood: { Args: { p_retro_id: string }; Returns: Json };
      set_retro_mood: { Args: { p_retro_id: string; p_mood: string | null }; Returns: Json };
      card_reactions: {
        Args: { p_retro_id: string; p_card_ids?: string[] };
        Returns: { card_id: string; counts: Json; mine: string[] }[];
      };
      set_card_reaction: { Args: { p_card_id: string; p_reaction: string; p_on: boolean }; Returns: Json };
      polls_of_retro: { Args: { p_retro_id: string }; Returns: Json };
      start_poll: {
        Args: { p_retro_id: string; p_poll_id: string; p_question: string; p_options: string[] };
        Returns: Json;
      };
      close_poll: { Args: { p_poll_id: string }; Returns: Json };
      answer_poll: { Args: { p_poll_id: string; p_choice: number }; Returns: Json };
      check_retro_access: {
        Args: { p_retro_id: string };
        Returns: {
          team_id: string;
          team_name: string;
          retro_name: string;
          is_team_member: boolean;
        }[];
      };
      reviewable_action_items: {
        Args: { p_retro_id: string };
        Returns: string[];
      };
      resolve_previous_action_item: {
        Args: { p_retro_id: string; p_item_id: string; p_decision: string };
        Returns: Json;
      };
      claim_moderator: {
        Args: { p_retro_id: string };
        Returns: undefined;
      };
      transfer_moderator: {
        Args: { p_retro_id: string; p_new_user_id: string };
        Returns: undefined;
      };
      touch_participant: {
        Args: { p_retro_id: string };
        Returns: undefined;
      };
      mark_participant_away: {
        Args: { p_retro_id: string };
        Returns: undefined;
      };
      dissolve_group_if_empty: {
        Args: { p_group_id: string };
        Returns: undefined;
      };
      invite_team_name: {
        Args: { p_token: string };
        Returns: string | null;
      };
      join_team_via_invite: {
        Args: { p_token: string };
        Returns: undefined;
      };
      save_push_subscription: {
        Args: { p_endpoint: string; p_p256dh: string; p_auth: string };
        Returns: undefined;
      };
      remove_push_subscription: {
        Args: { p_endpoint: string; p_p256dh: string; p_auth: string };
        Returns: undefined;
      };
      claim_retro_notification: {
        Args: { p_secret: string; p_retro_id: string };
        Returns: Json;
      };
      claim_test_notification: {
        Args: { p_secret: string; p_endpoint: string };
        Returns: Json;
      };
      drop_push_subscriptions: {
        Args: { p_secret: string; p_ids: string[] };
        Returns: undefined;
      };
      join_team_via_retro: {
        Args: { p_retro_id: string };
        Returns: undefined;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
}
