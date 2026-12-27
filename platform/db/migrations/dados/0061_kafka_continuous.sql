ALTER TABLE dados.custom_schedules DROP CONSTRAINT custom_schedules_cadence_check;
ALTER TABLE dados.custom_schedules ADD CONSTRAINT custom_schedules_cadence_check
  CHECK (cadence IN ('continuous','15m','hourly','daily','weekly'));
