-- Synthetic legacy Sourcebans++ fixture for the ozf-bans suite.
-- Every value in this file is invented test data:
--   * SteamIDs use the synthetic base 900000000+ (and deliberately invalid IDs)
--   * Emails use the reserved .test TLD
--   * IPv4 addresses use RFC 5737 TEST-NET ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24)
--   * The bcrypt hash is a generated test-only $2y$ hash for the synthetic
--     plaintext `synthetic-test-password-only` (never a production hash)
-- Do NOT replace any value here with real dump/production data.
--
-- Load with:
--   docker compose -f web/docker-compose.test.yml exec -T mariadb \
--     mariadb -uroot -ptest-root-password < web/tests/fixtures/legacy-sample.sql
-- or:
--   pnpm --dir web test:fixture:load

CREATE DATABASE IF NOT EXISTS `sourcebans_legacy` CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
USE `sourcebans_legacy`;

SET SQL_MODE='NO_AUTO_VALUE_ON_ZERO';
SET NAMES utf8mb4;

DROP TABLE IF EXISTS `sb_admins`;
CREATE TABLE `sb_admins` (
  `aid` int(6) NOT NULL AUTO_INCREMENT,
  `user` varchar(64) NOT NULL,
  `authid` varchar(64) NOT NULL DEFAULT '',
  `password` varchar(128) NOT NULL,
  `gid` int(6) NOT NULL,
  `email` varchar(128) NOT NULL,
  `validate` varchar(128) DEFAULT NULL,
  `extraflags` int(10) NOT NULL,
  `immunity` int(10) NOT NULL DEFAULT 0,
  `srv_group` varchar(128) DEFAULT NULL,
  `srv_flags` varchar(64) DEFAULT NULL,
  `srv_password` varchar(128) DEFAULT NULL,
  `lastvisit` int(11) DEFAULT NULL,
  PRIMARY KEY (`aid`),
  UNIQUE KEY `user` (`user`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_admins_servers_groups`;
CREATE TABLE `sb_admins_servers_groups` (
  `admin_id` int(10) NOT NULL,
  `group_id` int(10) NOT NULL,
  `srv_group_id` int(10) NOT NULL,
  `server_id` int(10) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_banlog`;
CREATE TABLE `sb_banlog` (
  `sid` int(6) NOT NULL,
  `time` int(11) NOT NULL,
  `name` varchar(128) NOT NULL,
  `bid` int(6) NOT NULL,
  PRIMARY KEY (`sid`,`time`,`bid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_bans`;
CREATE TABLE `sb_bans` (
  `bid` int(6) NOT NULL AUTO_INCREMENT,
  `ip` varchar(32) DEFAULT NULL,
  `authid` varchar(64) NOT NULL DEFAULT '',
  `name` varchar(128) NOT NULL DEFAULT 'unnamed',
  `created` int(11) NOT NULL DEFAULT 0,
  `ends` int(11) NOT NULL DEFAULT 0,
  `length` int(10) NOT NULL DEFAULT 0,
  `reason` text NOT NULL,
  `aid` int(6) NOT NULL DEFAULT 0,
  `adminIp` varchar(128) NOT NULL DEFAULT '',
  `sid` int(6) NOT NULL DEFAULT 0,
  `country` varchar(4) DEFAULT NULL,
  `RemovedBy` int(8) DEFAULT NULL,
  `RemoveType` varchar(3) DEFAULT NULL,
  `RemovedOn` int(10) DEFAULT NULL,
  `type` tinyint(4) NOT NULL DEFAULT 0,
  `ureason` text DEFAULT NULL,
  PRIMARY KEY (`bid`),
  KEY `sid` (`sid`),
  KEY `type_authid` (`type`,`authid`),
  KEY `type_ip` (`type`,`ip`),
  FULLTEXT KEY `reason` (`reason`),
  FULLTEXT KEY `authid_2` (`authid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_comments`;
CREATE TABLE `sb_comments` (
  `cid` int(6) NOT NULL AUTO_INCREMENT,
  `bid` int(6) NOT NULL,
  `type` varchar(1) NOT NULL,
  `aid` int(6) NOT NULL,
  `commenttxt` longtext NOT NULL,
  `added` int(11) NOT NULL,
  `editaid` int(6) DEFAULT NULL,
  `edittime` int(11) DEFAULT NULL,
  KEY `cid` (`cid`),
  FULLTEXT KEY `commenttxt` (`commenttxt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_comms`;
CREATE TABLE `sb_comms` (
  `bid` int(6) NOT NULL AUTO_INCREMENT,
  `authid` varchar(64) NOT NULL,
  `name` varchar(128) NOT NULL DEFAULT 'unnamed',
  `created` int(11) NOT NULL DEFAULT 0,
  `ends` int(11) NOT NULL DEFAULT 0,
  `length` int(10) NOT NULL DEFAULT 0,
  `reason` text NOT NULL,
  `aid` int(6) NOT NULL DEFAULT 0,
  `adminIp` varchar(128) NOT NULL DEFAULT '',
  `sid` int(6) NOT NULL DEFAULT 0,
  `RemovedBy` int(8) DEFAULT NULL,
  `RemoveType` varchar(3) DEFAULT NULL,
  `RemovedOn` int(11) DEFAULT NULL,
  `type` tinyint(4) NOT NULL DEFAULT 0 COMMENT '1 - Mute, 2 - Gag',
  `ureason` text DEFAULT NULL,
  PRIMARY KEY (`bid`),
  KEY `sid` (`sid`),
  KEY `type` (`type`),
  KEY `RemoveType` (`RemoveType`),
  KEY `authid` (`authid`),
  KEY `created` (`created`),
  KEY `aid` (`aid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_demos`;
CREATE TABLE `sb_demos` (
  `demid` int(6) NOT NULL,
  `demtype` varchar(1) NOT NULL,
  `filename` varchar(128) NOT NULL,
  `origname` varchar(128) NOT NULL,
  PRIMARY KEY (`demid`,`demtype`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_groups`;
CREATE TABLE `sb_groups` (
  `gid` int(6) NOT NULL AUTO_INCREMENT,
  `type` smallint(6) NOT NULL DEFAULT 0,
  `name` varchar(128) NOT NULL DEFAULT 'unnamed',
  `flags` int(10) NOT NULL,
  PRIMARY KEY (`gid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_log`;
CREATE TABLE `sb_log` (
  `lid` int(11) NOT NULL AUTO_INCREMENT,
  `type` enum('m','w','e') NOT NULL,
  `title` varchar(512) NOT NULL,
  `message` text NOT NULL,
  `function` text NOT NULL,
  `query` text NOT NULL,
  `aid` int(11) NOT NULL,
  `host` text NOT NULL,
  `created` int(11) NOT NULL,
  PRIMARY KEY (`lid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_login_tokens`;
CREATE TABLE `sb_login_tokens` (
  `jti` varchar(16) NOT NULL,
  `secret` varchar(64) NOT NULL,
  `lastAccessed` int(11) NOT NULL,
  PRIMARY KEY (`jti`),
  UNIQUE KEY `secret` (`secret`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_mods`;
CREATE TABLE `sb_mods` (
  `mid` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(128) NOT NULL,
  `icon` varchar(128) NOT NULL,
  `modfolder` varchar(64) NOT NULL,
  `steam_universe` tinyint(4) NOT NULL DEFAULT 0,
  `enabled` tinyint(4) NOT NULL DEFAULT 1,
  PRIMARY KEY (`mid`),
  UNIQUE KEY `modfolder` (`modfolder`),
  UNIQUE KEY `name` (`name`),
  KEY `steam_universe` (`steam_universe`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_notes`;
CREATE TABLE `sb_notes` (
  `nid` int(10) NOT NULL AUTO_INCREMENT,
  `steam_id` varchar(64) NOT NULL DEFAULT '',
  `aid` int(6) NOT NULL,
  `body` text NOT NULL,
  `created` int(11) NOT NULL DEFAULT '0',
  PRIMARY KEY (`nid`),
  KEY `steam_id` (`steam_id`),
  KEY `aid` (`aid`),
  KEY `created` (`created`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_overrides`;
CREATE TABLE `sb_overrides` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `type` enum('command','group') NOT NULL,
  `name` varchar(32) NOT NULL,
  `flags` varchar(30) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `type` (`type`,`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_protests`;
CREATE TABLE `sb_protests` (
  `pid` int(6) NOT NULL AUTO_INCREMENT,
  `bid` int(6) NOT NULL,
  `datesubmitted` int(11) NOT NULL,
  `reason` text NOT NULL,
  `email` varchar(128) NOT NULL,
  `archiv` tinyint(1) DEFAULT 0,
  `archivedby` int(11) DEFAULT NULL,
  `pip` varchar(64) NOT NULL,
  PRIMARY KEY (`pid`),
  KEY `bid` (`bid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_servers`;
CREATE TABLE `sb_servers` (
  `sid` int(6) NOT NULL AUTO_INCREMENT,
  `ip` varchar(64) NOT NULL,
  `port` int(5) NOT NULL,
  `rcon` varchar(64) NOT NULL,
  `modid` int(10) NOT NULL,
  `enabled` tinyint(4) NOT NULL DEFAULT 1,
  PRIMARY KEY (`sid`),
  UNIQUE KEY `ip` (`ip`,`port`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_servers_groups`;
CREATE TABLE `sb_servers_groups` (
  `server_id` int(10) NOT NULL,
  `group_id` int(10) NOT NULL,
  PRIMARY KEY (`server_id`,`group_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_settings`;
CREATE TABLE `sb_settings` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `setting` varchar(128) NOT NULL,
  `value` text NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `setting` (`setting`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_srvgroups`;
CREATE TABLE `sb_srvgroups` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `flags` varchar(30) NOT NULL,
  `immunity` int(10) unsigned NOT NULL,
  `name` varchar(120) NOT NULL,
  `groups_immune` varchar(255) NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_srvgroups_overrides`;
CREATE TABLE `sb_srvgroups_overrides` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `group_id` smallint(5) unsigned NOT NULL,
  `type` enum('command','group') NOT NULL,
  `name` varchar(32) NOT NULL,
  `access` enum('allow','deny') NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `group_id` (`group_id`,`type`,`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

DROP TABLE IF EXISTS `sb_submissions`;
CREATE TABLE `sb_submissions` (
  `subid` int(6) NOT NULL AUTO_INCREMENT,
  `submitted` int(11) NOT NULL,
  `ModID` int(6) NOT NULL,
  `SteamId` varchar(64) NOT NULL DEFAULT 'unnamed',
  `name` varchar(128) NOT NULL,
  `email` varchar(128) NOT NULL,
  `reason` text NOT NULL,
  `ip` varchar(64) NOT NULL,
  `subname` varchar(128) DEFAULT NULL,
  `sip` varchar(64) DEFAULT NULL,
  `archiv` tinyint(1) DEFAULT 0,
  `archivedby` int(11) DEFAULT NULL,
  `server` tinyint(3) DEFAULT NULL,
  PRIMARY KEY (`subid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- ---------------------------------------------------------------------------
-- Synthetic rows: quirks referenced by plan task T2
-- ---------------------------------------------------------------------------

-- sb_admins: CONSOLE aid 0, owner flag 16777216, gid=-1, negative extraflags,
-- trailing whitespace in authids, blank email/srv fields, invalid authid,
-- synthetic $2y$ bcrypt hash (plaintext: synthetic-test-password-only)
INSERT INTO `sb_admins` VALUES
(0,'CONSOLE','STEAM_ID_SERVER','',0,'',NULL,0,0,NULL,NULL,NULL,NULL),
(1,'synthetic_owner','STEAM_0:0:900000001 ','$2y$10$VhfKhJYpFB9EEl8uAxbq0eOeNXpqUsvwi.MlKAB/cYkjnhDz0I6De',-1,'owner@example.test',NULL,16777216,100,NULL,NULL,NULL,NULL),
(2,'synthetic_negflags','STEAM_0:1:900000002','$2y$10$VhfKhJYpFB9EEl8uAxbq0eOeNXpqUsvwi.MlKAB/cYkjnhDz0I6De',1,'negflags@example.test',NULL,-2147483392,0,'','','',1792638975),
(3,'synthetic_blank','STEAM_0:1:900000003  ','$2y$10$VhfKhJYpFB9EEl8uAxbq0eOeNXpqUsvwi.MlKAB/cYkjnhDz0I6De',1,'',NULL,0,0,'','','',NULL),
(4,'synthetic_invalid','NOT-A-STEAMID','$2y$10$VhfKhJYpFB9EEl8uAxbq0eOeNXpqUsvwi.MlKAB/cYkjnhDz0I6De',2,'invalid@example.test',NULL,0,0,NULL,NULL,NULL,NULL),
(5,'synthetic_groupadmin','STEAM_1:0:900000005','$2y$10$VhfKhJYpFB9EEl8uAxbq0eOeNXpqUsvwi.MlKAB/cYkjnhDz0I6De',2,'groupadmin@example.test',NULL,-1,50,'','',NULL,1792669671);

-- sb_groups / sb_srvgroups: owner flag, negative mask, empty group
INSERT INTO `sb_groups` VALUES
(1,0,'Synthetic Moderators',13),
(2,0,'Synthetic Negative Mask',-1),
(3,0,'Synthetic Owner Group',16777216),
(4,0,'Synthetic Empty Group',0);

INSERT INTO `sb_srvgroups` VALUES
(1,'abcdefghijklmnopqrstuvwxyz',0,'Synthetic Server Admins',''),
(2,'',100,'Synthetic Server Root','1');

INSERT INTO `sb_admins_servers_groups` VALUES
(1,-1,1,-1),
(2,1,2,-1),
(3,-1,2,-1);

INSERT INTO `sb_mods` VALUES
(1,'Synthetic Roleplay Mod','','syntheticmod',0,1);

INSERT INTO `sb_servers` VALUES
(1,'192.0.2.10',27015,'synthetic-rcon-placeholder',1,1),
(2,'198.51.100.20',27015,'',1,0);

INSERT INTO `sb_servers_groups` VALUES
(1,1),
(2,1);

-- sb_bans: permanent, expired, future timed, duplicate active identity,
-- unbanned (U), deleted (D), IP ban, HTML entities, invalid IDs/IPs,
-- null/blank fields, trailing SteamID spaces.
INSERT INTO `sb_bans` VALUES
(1,NULL,'STEAM_0:0:900000001','Synthetic Permanent Player',1796083200,0,0,'Synthetic permanent reason',1,'192.0.2.1',1,'AU',NULL,NULL,NULL,0,NULL),
(2,NULL,'STEAM_0:1:900000004','Synthetic Expired Player',1735689600,1738368000,2678400,'Synthetic expired reason',2,'192.0.2.2',1,'AU',NULL,NULL,NULL,0,NULL),
(3,NULL,'STEAM_0:1:900000002 ','Synthetic Future Timed Player',1796083200,1803859200,7776000,'Synthetic timed reason',2,'192.0.2.3',1,'NZ',NULL,NULL,NULL,0,NULL),
(4,NULL,'STEAM_0:1:900000002','Synthetic Duplicate Active Player',1796170000,0,0,'Synthetic duplicate active reason',1,'192.0.2.4',2,NULL,NULL,NULL,NULL,0,NULL),
(5,NULL,'STEAM_0:0:900000005','Synthetic Unbanned Player',1796083200,0,0,'Synthetic unbanned reason',2,'192.0.2.5',1,'AU',1,'U',1796500000,0,'Synthetic unban explanation'),
(6,NULL,'STEAM_0:0:900000006','Synthetic Deleted Player',1796083200,0,0,'Synthetic deleted reason',2,'192.0.2.6',1,'AU',1,'D',1796600000,0,NULL),
(7,'203.0.113.77','','Synthetic IP Player',1796083200,0,0,'Synthetic IP reason',1,'192.0.2.7',1,NULL,NULL,NULL,NULL,1,NULL),
(8,NULL,'STEAM_0:1:900000008','Synthetic &amp; Entity &lt;Player&gt;',1796083200,0,0,'Synthetic reason &quot;quoted&quot; &#39;apos&#39; &amp; more',3,'',1,'AU',NULL,NULL,NULL,0,NULL),
(9,'999.999.999.999','not-a-steamid','',1796083200,0,0,'',0,'',0,NULL,NULL,NULL,NULL,1,NULL),
(10,NULL,'STEAM_0:0:900000010','   ',0,0,0,'',0,'',0,NULL,NULL,NULL,NULL,0,NULL),
(11,NULL,'STEAM_0:7:900000012','Synthetic Invalid SteamID Player',1796083200,0,0,'Synthetic invalid id reason',2,'192.0.2.8',1,'AU',NULL,NULL,NULL,0,NULL);

-- sb_comms: type 1 mute / 2 gag, permanent/expired/future/duplicate active,
-- unbanned/deleted, HTML entities, trailing SteamID space, invalid ID/blank.
INSERT INTO `sb_comms` VALUES
(1,'STEAM_0:0:900000001','Synthetic Mute Permanent',1796083200,0,0,'Synthetic mute reason',1,'192.0.2.11',1,NULL,NULL,NULL,1,NULL),
(2,'STEAM_0:1:900000002 ','Synthetic Gag Future',1796083200,1803859200,7776000,'Synthetic gag reason',2,'192.0.2.12',1,NULL,NULL,NULL,2,NULL),
(3,'STEAM_0:1:900000002','Synthetic Duplicate Active Mute',1796090000,0,0,'Synthetic duplicate comms reason',2,'192.0.2.13',1,NULL,NULL,NULL,1,NULL),
(4,'STEAM_0:0:900000004','Synthetic Expired Gag',1735689600,1738368000,2678400,'Synthetic expired comms reason',2,'192.0.2.14',1,NULL,NULL,NULL,2,NULL),
(5,'STEAM_0:0:900000005','Synthetic Unbanned Comms',1796083200,0,0,'Synthetic unbanned comms reason',2,'192.0.2.15',1,1,'U',1796500100,1,'Synthetic comms unban note'),
(6,'STEAM_0:0:900000006','Synthetic Deleted Comms',1796083200,0,0,'Synthetic deleted comms reason',2,'192.0.2.16',1,1,'D',1796600100,2,NULL),
(7,'STEAM_0:1:900000007','Synthetic &amp; Gag &lt;Player&gt;',1796083200,0,0,'Synthetic comms &quot;entity&quot; reason',3,'',1,NULL,NULL,NULL,2,NULL),
(8,'INVALID-COMMS-ID','',0,0,0,'',0,'',0,NULL,NULL,NULL,0,NULL);

-- sb_comments: comment on ban (type B) and comms (type C), edited comment,
-- entity text, nonempty rows.
INSERT INTO `sb_comments` VALUES
(1,1,'B',1,'Synthetic public comment on ban one',1796100000,NULL,NULL),
(2,1,'B',2,'Synthetic edited comment &amp; entity',1796110000,1,1796120000),
(3,2,'C',2,'Synthetic comment on comms two',1796130000,NULL,NULL),
(4,4,'B',1,'Synthetic comment on duplicate active ban',1796140000,NULL,NULL);

-- sb_notes: nonempty per-player staff notes with trailing-space steam_id.
INSERT INTO `sb_notes` VALUES
(1,'STEAM_0:1:900000002 ',1,'Synthetic staff note about synthetic player',1796150000),
(2,'STEAM_0:0:900000001',2,'Synthetic second staff note',1796160000);

-- sb_settings: nonempty flags/settings plus explicit blank values.
INSERT INTO `sb_settings` VALUES
(1,'template.title','Synthetic Bans Title'),
(2,'bans.customreasons','Synthetic Reason Alpha\nSynthetic Reason Beta\nSynthetic Reason Gamma'),
(3,'config.enablepubliccomments','1'),
(4,'config.enableprotest','1'),
(5,'config.enablecomms','1'),
(6,'config.enablesubmit','1'),
(7,'config.enablesteamlogin','0'),
(8,'config.dateformat','%Y-%m-%d %H:%M'),
(9,'banlist.bansperpage','25'),
(10,'banlist.hideadminname','0'),
(11,'banlist.hideplayerips','1'),
(12,'smtp.host','mailpit.example.test'),
(13,'smtp.user',''),
(14,'smtp.pass',''),
(15,'smtp.port','1025'),
(16,'smtp.verify_peer','0'),
(17,'dash.intro.text','Synthetic dashboard intro &amp; welcome'),
(18,'auth.maxlife','3600'),
(19,'config.theme','default'),
(20,'config.version','3.0.0-synthetic');

INSERT INTO `sb_protests` VALUES
(1,1,1796200000,'Synthetic protest reason &amp; appeal','protest@example.test',0,NULL,'192.0.2.50'),
(2,2,1796210000,'Synthetic archived protest','archived-protest@example.test',1,1,'198.51.100.51');

INSERT INTO `sb_submissions` VALUES
(1,1796220000,1,'STEAM_0:1:900000009 ','Synthetic Submitted Player','submitter@example.test','Synthetic submission reason','203.0.113.90','Synthetic Submitter','198.51.100.90',0,NULL,1),
(2,1796230000,1,'STEAM_0:1:900000009','Synthetic Archived Submission','archived-submitter@example.test','Synthetic archived submission reason','203.0.113.91',NULL,NULL,1,1,NULL);

INSERT INTO `sb_demos` VALUES
(1,'B','synthetic-demo-ban-1.dem','synthetic-ban-demo.dem'),
(2,'C','synthetic-demo-comms-1.dem','synthetic-comms-demo.dem');

INSERT INTO `sb_banlog` VALUES
(1,1796240000,'Synthetic Banlog Player',1),
(1,1796250000,'Synthetic Banlog Player Two',2);

INSERT INTO `sb_log` VALUES
(1,'m','Synthetic log title','Synthetic log message','synthetic_function','synthetic query placeholder',1,'192.0.2.60',1796260000),
(2,'w','Synthetic warning title','Synthetic warning message','synthetic_function','',2,'198.51.100.60',1796270000),
(3,'e','Synthetic error title','Synthetic error message','synthetic_function','',0,'',1796280000);

INSERT INTO `sb_overrides` VALUES
(1,'command','synthetic_command','abcdefghijklmnopqrstuvwxyz');

INSERT INTO `sb_srvgroups_overrides` VALUES
(1,1,'command','synthetic_cmd','allow'),
(2,2,'group','synthetic_group','deny');

INSERT INTO `sb_login_tokens` VALUES
('synthjti00000001','synthetic-token-secret-not-real',1796290000);
