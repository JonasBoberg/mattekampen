create table if not exists public.mattekampen_state (
  id integer primary key check (id = 1),
  data jsonb not null
);

alter table public.mattekampen_state enable row level security;
revoke all on public.mattekampen_state from anon, authenticated;
grant all on public.mattekampen_state to service_role;

create or replace function public.mattekampen_initial_state()
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  q1 text := gen_random_uuid()::text;
  q2 text := gen_random_uuid()::text;
  q3 text := gen_random_uuid()::text;
  q4 text := gen_random_uuid()::text;
  q5 text := gen_random_uuid()::text;
  questions jsonb;
begin
  questions := jsonb_build_array(
    jsonb_build_object('id', q1, 'prompt', 'Vad är 7 × 8?', 'answer', '56'),
    jsonb_build_object('id', q2, 'prompt', 'Vad är 144 ÷ 12?', 'answer', '12'),
    jsonb_build_object('id', q3, 'prompt', 'Vad är 25 % av 80?', 'answer', '20'),
    jsonb_build_object('id', q4, 'prompt', 'Vad är 3/4 skrivet i decimalform?', 'answer', '0,75'),
    jsonb_build_object('id', q5, 'prompt', 'En triangel har vinklarna 60° och 75°. Hur stor är den tredje vinkeln?', 'answer', '45')
  );

  return jsonb_build_object(
    'code', floor(random() * 900000 + 100000)::integer::text,
    'phase', 'setup',
    'teamLimit', 4,
    'teamSize', 4,
    'teams', jsonb_build_array(
      jsonb_build_object('id', 'team-1', 'name', 'Lag 1', 'score', 0),
      jsonb_build_object('id', 'team-2', 'name', 'Lag 2', 'score', 0),
      jsonb_build_object('id', 'team-3', 'name', 'Lag 3', 'score', 0),
      jsonb_build_object('id', 'team-4', 'name', 'Lag 4', 'score', 0)
    ),
    'players', '{}'::jsonb,
    'questions', questions,
    'selectedQuestionIds', jsonb_build_array(q1, q2, q3, q4, q5),
    'currentIndex', 0,
    'solvedTeamIds', '[]'::jsonb,
    'cooldownUntilByPlayer', '{}'::jsonb,
    'updatedAt', floor(extract(epoch from clock_timestamp()) * 1000)
  );
end;
$$;

create or replace function public.mattekampen_advance(p_state jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  next_index integer := coalesce((p_state->>'currentIndex')::integer, 0) + 1;
  next_state jsonb;
begin
  next_state := jsonb_set(p_state, '{currentIndex}', to_jsonb(next_index), true);
  next_state := jsonb_set(next_state, '{solvedTeamIds}', '[]'::jsonb, true);
  if next_index >= jsonb_array_length(next_state->'selectedQuestionIds') then
    next_state := jsonb_set(next_state, '{phase}', '"finished"'::jsonb, true);
  end if;
  return next_state;
end;
$$;

insert into public.mattekampen_state (id, data)
values (1, public.mattekampen_initial_state())
on conflict (id) do nothing;

create or replace function public.mattekampen_apply_action(p_action text, p_body jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_state jsonb;
  v_next jsonb;
  v_body jsonb := coalesce(p_body, '{}'::jsonb);
  v_player_id text;
  v_name text;
  v_team_id text;
  v_team_number integer;
  v_team_size integer;
  v_team_limit integer;
  v_question_id text;
  v_question jsonb;
  v_question_ids jsonb;
  v_questions jsonb;
  v_teams jsonb;
  v_players jsonb;
  v_player jsonb;
  v_answer text;
  v_expected text;
  v_retry_at bigint;
  v_now bigint;
  v_members integer;
  v_active_teams integer;
  v_solved_teams integer;
  v_invalid boolean;
begin
  select data into v_state
  from public.mattekampen_state
  where id = 1
  for update;

  if v_state is null then
    return jsonb_build_object('status', 503, 'error', 'Matchdatabasen saknar startdata. Kör schema.sql i Supabase SQL Editor.');
  end if;

  if p_action = 'join' then
    if v_state->>'phase' <> 'setup' then
      return jsonb_build_object('status', 409, 'error', 'Matchen har redan startat.');
    end if;
    v_player_id := left(trim(coalesce(v_body->>'playerId', '')), 100);
    v_name := left(trim(coalesce(v_body->>'name', '')), 24);
    v_team_id := coalesce(v_body->>'teamId', '');
    if v_player_id = '' or v_name = '' or v_team_id = '' then
      return jsonb_build_object('status', 400, 'error', 'Fyll i namn och välj ett lag.');
    end if;
    if coalesce(v_body->>'code', '') <> (v_state->>'code') then
      return jsonb_build_object('status', 403, 'error', 'Matchkoden stämmer inte. Kontrollera koden på tavlan.');
    end if;
    if not exists (
      select 1 from jsonb_array_elements(v_state->'teams') as team(value)
      where value->>'id' = v_team_id
    ) then
      return jsonb_build_object('status', 400, 'error', 'Välj ett lag som finns i matchen.');
    end if;
    v_player := v_state->'players'->v_player_id;
    if v_player is null then
      select count(*) into v_members
      from jsonb_each(v_state->'players') as player(key, value)
      where value->>'teamId' = v_team_id;
      if v_members >= (v_state->>'teamSize')::integer then
        select value->>'name' into v_name
        from jsonb_array_elements(v_state->'teams') as team(value)
        where value->>'id' = v_team_id;
        return jsonb_build_object('status', 409, 'error', coalesce(v_name, 'Laget') || ' är fullt.');
      end if;
    elsif v_player->>'teamId' <> v_team_id then
      return jsonb_build_object('status', 409, 'error', 'Den här enheten är redan ansluten till ett annat lag.');
    end if;
    v_player := jsonb_build_object('id', v_player_id, 'name', left(trim(coalesce(v_body->>'name', '')), 24), 'teamId', v_team_id);
    v_state := jsonb_set(v_state, array['players', v_player_id], v_player, true);
    update public.mattekampen_state set data = v_state where id = 1;
    return jsonb_build_object('status', 200, 'data', jsonb_build_object('player', v_player));
  end if;

  if p_action = 'answer' then
    v_player_id := left(coalesce(v_body->>'playerId', ''), 100);
    v_player := v_state->'players'->v_player_id;
    if v_state->>'phase' <> 'running' or v_player is null then
      return jsonb_build_object('status', 409, 'error', 'Du är inte med i en pågående match.');
    end if;
    v_team_id := v_player->>'teamId';
    if (v_state->'solvedTeamIds') @> jsonb_build_array(v_team_id) then
      return jsonb_build_object('status', 409, 'error', 'Ditt lag har redan klarat den här uppgiften.');
    end if;
    v_now := floor(extract(epoch from clock_timestamp()) * 1000)::bigint;
    v_retry_at := coalesce((v_state->'cooldownUntilByPlayer'->>v_player_id)::bigint, 0);
    if v_retry_at > v_now then
      return jsonb_build_object('status', 429, 'error', 'Vänta lite innan du försöker igen.', 'retryAt', v_retry_at);
    end if;
    v_question_id := v_state->'selectedQuestionIds'->>((v_state->>'currentIndex')::integer);
    select value into v_question
    from jsonb_array_elements(v_state->'questions') as question(value)
    where value->>'id' = v_question_id;
    if v_question is null then
      return jsonb_build_object('status', 500, 'error', 'Matchens aktuella uppgift saknas.');
    end if;
    v_answer := replace(regexp_replace(lower(trim(coalesce(v_body->>'answer', ''))), '\s', '', 'g'), ',', '.');
    v_expected := replace(regexp_replace(lower(trim(v_question->>'answer')), '\s', '', 'g'), ',', '.');
    if v_answer <> v_expected then
      v_retry_at := v_now + 5000;
      v_state := jsonb_set(v_state, array['cooldownUntilByPlayer', v_player_id], to_jsonb(v_retry_at), true);
      update public.mattekampen_state set data = v_state where id = 1;
      return jsonb_build_object(
        'status', 200,
        'data', jsonb_build_object(
          'correct', false,
          'message', 'Inte riktigt. Vänta 5 sekunder innan du försöker igen.',
          'retryAt', v_retry_at
        )
      );
    end if;

    select coalesce(jsonb_agg(
      case when team.value->>'id' = v_team_id then
        jsonb_set(team.value, '{score}', to_jsonb(coalesce((team.value->>'score')::integer, 0) + 1), true)
      else team.value end
      order by team.ordinality
    ), '[]'::jsonb)
    into v_teams
    from jsonb_array_elements(v_state->'teams') with ordinality as team(value, ordinality);

    v_state := jsonb_set(v_state, '{teams}', v_teams, true);
    v_state := jsonb_set(
      v_state,
      '{solvedTeamIds}',
      coalesce(v_state->'solvedTeamIds', '[]'::jsonb) || jsonb_build_array(v_team_id),
      true
    );

    select count(*),
           count(*) filter (where v_state->'solvedTeamIds' @> jsonb_build_array(team.value->>'id'))
    into v_active_teams, v_solved_teams
    from jsonb_array_elements(v_state->'teams') as team(value)
    where exists (
      select 1 from jsonb_each(v_state->'players') as player(key, value)
      where value->>'teamId' = team.value->>'id'
    );

    if v_active_teams > 0 and v_active_teams = v_solved_teams then
      v_state := public.mattekampen_advance(v_state);
    end if;
    update public.mattekampen_state set data = v_state where id = 1;
    return jsonb_build_object(
      'status', 200,
      'data', jsonb_build_object(
        'correct', true,
        'message', 'Rätt svar! ' || coalesce(v_team_id, 'Laget') || ' får en poäng.',
        'state', v_state,
        'roundComplete', v_active_teams > 0 and v_active_teams = v_solved_teams
      )
    );
  end if;

  if p_action = 'configure' then
    if v_state->>'phase' <> 'setup' then
      return jsonb_build_object('status', 409, 'error', 'Matchinställningarna kan inte ändras när matchen har startat.');
    end if;
    if coalesce(v_body->>'teamLimit', '') !~ '^[0-9]+$' or
       coalesce(v_body->>'teamSize', '') !~ '^[0-9]+$' then
      return jsonb_build_object('status', 400, 'error', 'Välj 2–8 lag och 1–12 elever per lag.');
    end if;
    v_team_limit := (v_body->>'teamLimit')::integer;
    v_team_size := (v_body->>'teamSize')::integer;
    v_question_ids := v_body->'selectedQuestionIds';
    if v_team_limit is null or v_team_limit < 2 or v_team_limit > 8 or
       v_team_size is null or v_team_size < 1 or v_team_size > 12 then
      return jsonb_build_object('status', 400, 'error', 'Välj 2–8 lag och 1–12 elever per lag.');
    end if;
    if coalesce(jsonb_typeof(v_question_ids), '') <> 'array' or jsonb_array_length(v_question_ids) = 0 then
      return jsonb_build_object('status', 400, 'error', 'Välj minst en uppgift från uppgiftsbanken.');
    end if;
    select exists (
      select 1
      from jsonb_array_elements_text(v_question_ids) as selected(id)
      where not exists (
        select 1 from jsonb_array_elements(v_state->'questions') as question(value)
        where value->>'id' = selected.id
      )
    ) into v_invalid;
    if v_invalid then
      return jsonb_build_object('status', 400, 'error', 'En vald uppgift finns inte längre i uppgiftsbanken.');
    end if;

    for v_player in select value from jsonb_each(v_state->'players')
    loop
      v_team_number := substring(v_player->>'teamId' from '^team-([0-9]+)$')::integer;
      if v_team_number is null or v_team_number > v_team_limit then
        return jsonb_build_object('status', 409, 'error', 'Ett lag som redan har elever skulle tas bort. Be dem byta lag eller starta en ny match.');
      end if;
      select count(*) into v_members
      from jsonb_each(v_state->'players') as player(key, value)
      where value->>'teamId' = v_player->>'teamId';
      if v_members > v_team_size then
        return jsonb_build_object('status', 409, 'error', 'Ett lag har fler elever än den valda lagstorleken.');
      end if;
    end loop;

    select jsonb_agg(
      jsonb_build_object('id', 'team-' || team_number, 'name', 'Lag ' || team_number, 'score', 0)
      order by team_number
    ) into v_teams
    from generate_series(1, v_team_limit) as generated(team_number);
    v_state := jsonb_set(v_state, '{teamLimit}', to_jsonb(v_team_limit), true);
    v_state := jsonb_set(v_state, '{teamSize}', to_jsonb(v_team_size), true);
    v_state := jsonb_set(v_state, '{teams}', v_teams, true);
    v_state := jsonb_set(v_state, '{selectedQuestionIds}', v_question_ids, true);
    v_state := jsonb_set(v_state, '{currentIndex}', '0'::jsonb, true);
    v_state := jsonb_set(v_state, '{solvedTeamIds}', '[]'::jsonb, true);
    update public.mattekampen_state set data = v_state where id = 1;
    return jsonb_build_object('status', 200, 'data', v_state);
  end if;

  if p_action = 'add_question' then
    if v_state->>'phase' <> 'setup' then
      return jsonb_build_object('status', 409, 'error', 'Uppgiftsbanken kan bara ändras före matchen.');
    end if;
    v_name := left(trim(coalesce(v_body->>'prompt', '')), 300);
    v_answer := left(trim(coalesce(v_body->>'answer', '')), 100);
    if v_name = '' or v_answer = '' then
      return jsonb_build_object('status', 400, 'error', 'Skriv både en uppgift och ett svar.');
    end if;
    v_question := jsonb_build_object('id', gen_random_uuid()::text, 'prompt', v_name, 'answer', v_answer);
    v_state := jsonb_set(v_state, '{questions}', v_state->'questions' || jsonb_build_array(v_question), true);
    update public.mattekampen_state set data = v_state where id = 1;
    return jsonb_build_object('status', 201, 'data', v_state);
  end if;

  if p_action = 'delete_question' then
    if v_state->>'phase' <> 'setup' then
      return jsonb_build_object('status', 409, 'error', 'Uppgifter kan bara tas bort före matchen.');
    end if;
    v_question_id := coalesce(v_body->>'id', '');
    select coalesce(jsonb_agg(question.value order by question.ordinality), '[]'::jsonb) into v_questions
    from jsonb_array_elements(v_state->'questions') with ordinality as question(value, ordinality)
    where question.value->>'id' <> v_question_id;
    select coalesce(jsonb_agg(to_jsonb(selected.id) order by selected.ordinality), '[]'::jsonb) into v_question_ids
    from jsonb_array_elements_text(v_state->'selectedQuestionIds') with ordinality as selected(id, ordinality)
    where selected.id <> v_question_id;
    v_state := jsonb_set(v_state, '{questions}', v_questions, true);
    v_state := jsonb_set(v_state, '{selectedQuestionIds}', v_question_ids, true);
    update public.mattekampen_state set data = v_state where id = 1;
    return jsonb_build_object('status', 200, 'data', v_state);
  end if;

  if p_action = 'start' then
    if v_state->>'phase' <> 'setup' or jsonb_array_length(v_state->'selectedQuestionIds') = 0 or
       jsonb_array_length(v_state->'teams') = 0 then
      return jsonb_build_object('status', 409, 'error', 'Kontrollera lag och välj minst en uppgift innan du startar.');
    end if;
    if not exists (select 1 from jsonb_each(v_state->'players')) then
      return jsonb_build_object('status', 409, 'error', 'Vänta tills minst en elev har anslutit.');
    end if;
    select jsonb_agg(jsonb_set(team.value, '{score}', '0'::jsonb, true) order by team.ordinality)
    into v_teams
    from jsonb_array_elements(v_state->'teams') with ordinality as team(value, ordinality);
    v_state := jsonb_set(v_state, '{teams}', v_teams, true);
    v_state := jsonb_set(v_state, '{currentIndex}', '0'::jsonb, true);
    v_state := jsonb_set(v_state, '{solvedTeamIds}', '[]'::jsonb, true);
    v_state := jsonb_set(v_state, '{cooldownUntilByPlayer}', '{}'::jsonb, true);
    v_state := jsonb_set(v_state, '{phase}', '"running"'::jsonb, true);
    update public.mattekampen_state set data = v_state where id = 1;
    return jsonb_build_object('status', 200, 'data', v_state);
  end if;

  if p_action = 'next' then
    if v_state->>'phase' <> 'running' then
      return jsonb_build_object('status', 409, 'error', 'Det finns ingen aktiv uppgift att gå vidare från.');
    end if;
    v_state := public.mattekampen_advance(v_state);
    update public.mattekampen_state set data = v_state where id = 1;
    return jsonb_build_object('status', 200, 'data', v_state);
  end if;

  if p_action = 'finish' then
    if v_state->>'phase' <> 'running' then
      return jsonb_build_object('status', 409, 'error', 'Det finns ingen pågående match att avsluta.');
    end if;
    v_state := jsonb_set(v_state, '{phase}', '"finished"'::jsonb, true);
    update public.mattekampen_state set data = v_state where id = 1;
    return jsonb_build_object('status', 200, 'data', v_state);
  end if;

  if p_action = 'reset' then
    v_next := public.mattekampen_initial_state();
    v_next := jsonb_set(v_next, '{questions}', v_state->'questions', true);
    select coalesce(jsonb_agg(to_jsonb(selected.id) order by selected.ordinality), '[]'::jsonb) into v_question_ids
    from jsonb_array_elements_text(v_state->'selectedQuestionIds') with ordinality as selected(id, ordinality)
    where exists (
      select 1 from jsonb_array_elements(v_state->'questions') as question(value)
      where value->>'id' = selected.id
    );
    if jsonb_array_length(v_question_ids) = 0 then
      select coalesce(jsonb_agg(to_jsonb(question.value->>'id') order by question.ordinality), '[]'::jsonb)
      into v_question_ids
      from jsonb_array_elements(v_state->'questions') with ordinality as question(value, ordinality);
    end if;
    v_next := jsonb_set(v_next, '{selectedQuestionIds}', v_question_ids, true);
    v_next := jsonb_set(v_next, '{teamLimit}', v_state->'teamLimit', true);
    v_next := jsonb_set(v_next, '{teamSize}', v_state->'teamSize', true);
    select jsonb_agg(
      jsonb_build_object('id', 'team-' || team_number, 'name', 'Lag ' || team_number, 'score', 0)
      order by team_number
    ) into v_teams
    from generate_series(1, (v_state->>'teamLimit')::integer) as generated(team_number);
    v_next := jsonb_set(v_next, '{teams}', v_teams, true);
    update public.mattekampen_state set data = v_next where id = 1;
    return jsonb_build_object('status', 200, 'data', jsonb_build_object('ok', true));
  end if;

  return jsonb_build_object('status', 404, 'error', 'API-anropet finns inte.');
end;
$$;

revoke all on function public.mattekampen_initial_state() from public, anon, authenticated;
revoke all on function public.mattekampen_advance(jsonb) from public, anon, authenticated;
revoke all on function public.mattekampen_apply_action(text, jsonb) from public, anon, authenticated;
grant execute on function public.mattekampen_apply_action(text, jsonb) to service_role;
