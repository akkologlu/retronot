type DatabaseError = { message: string; hint?: string | null } | null | undefined

/**
 * Whether the database refused because the retro has moved on or is archived
 * (migration 075). Its message then says what happened, and trying again does
 * not help.
 */
export const retroMovedOn = (error: DatabaseError) => error?.hint === 'phase'

/** What to tell about a change that was not saved. */
export const refusalText = (error: DatabaseError, otherwise: string) =>
  error && retroMovedOn(error) ? error.message : otherwise
