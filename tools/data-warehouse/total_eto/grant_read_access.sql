-- Total ETO's SQL Server (SERVER-APP1, database SDC): read-only access for the
-- warehouse copy job. Run once in SSMS, signed in as a SQL Server admin.
--
-- The job runs as the Windows account SERVER-APP1\svc-datawarehouse and signs in
-- as itself, so there is no password to create or store. db_datareader lets it
-- read tables and nothing else: no writes, no schema changes, no other database.
-- Safe to re-run.

USE [master];
IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'SERVER-APP1\svc-datawarehouse')
    CREATE LOGIN [SERVER-APP1\svc-datawarehouse] FROM WINDOWS WITH DEFAULT_DATABASE = [SDC];

USE [SDC];
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'SERVER-APP1\svc-datawarehouse')
    CREATE USER [SERVER-APP1\svc-datawarehouse] FOR LOGIN [SERVER-APP1\svc-datawarehouse];
ALTER ROLE [db_datareader] ADD MEMBER [SERVER-APP1\svc-datawarehouse];

-- Optional: the same read-only access for a person who runs the job by hand
-- (a dry run, or the first copy). Uncomment and put in their account.
-- USE [master];
-- IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'STEVENDOUGLAS\jculp')
--     CREATE LOGIN [STEVENDOUGLAS\jculp] FROM WINDOWS WITH DEFAULT_DATABASE = [SDC];
-- USE [SDC];
-- IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'STEVENDOUGLAS\jculp')
--     CREATE USER [STEVENDOUGLAS\jculp] FOR LOGIN [STEVENDOUGLAS\jculp];
-- ALTER ROLE [db_datareader] ADD MEMBER [STEVENDOUGLAS\jculp];
