-- FU-209R1: more refused license names, and refused license URLs. The patterns are those of
-- REFUSED_LICENSE_NAMES and REFUSED_LICENSE_URLS in the domain. To change them, add a migration that
-- replaces the constraint, as this one does.
--
-- NOT VALID: the rules hold for every new row. A row that an earlier rule accepted stays and stays
-- readable, because a registered asset is immutable. docs/contracts/asset-registry.md tells how to
-- review such rows.
ALTER TABLE assets DROP CONSTRAINT assets_license;
ALTER TABLE assets ADD CONSTRAINT assets_license CHECK (
  (license_kind = 'spdx' AND license_id IN
    ('CC0-1.0', 'CC-BY-3.0', 'CC-BY-4.0', 'MIT', 'ISC', 'Apache-2.0')) OR
  (license_kind = 'named' AND license_url IS NOT NULL
    AND license_id COLLATE "C" ~ '^[ -~]*[A-Za-z][ -~]*$'
    AND btrim(regexp_replace(lower(license_id COLLATE "C"), '[^a-z]+', ' ', 'g')) !~ ALL (ARRAY[
      '^((the |a )?licen[cs]e )?(unknown|none|null|nil|n ?a|no ?assertion|unlicensed|undefined|unspecified|tb[acd]|todo|pending|missing|other|custom|various)( licen[cs]e)?$',
      '^((the |a )?licen[cs]e )?(is )?not (known|specified|stated|provided|given|available|applicable|sure)$',
      '^([a-z]|(the |a |no |without )?(a )?licen[cs]e|to be (determined|confirmed|announced)|all rights reserved)$',
      '^(the )?(c ?c( ?zero)?|c ?c ?b ?y|mit|isc|apache)( v)?( ?licen[cs]e)?( v)?$',
      '(^| )((c ?c|b ?y|attribution|(creative ?)?commons) ?)*n ?[cd]( ?(b ?y|n ?[cd]|s ?a))*( ?v)?( |$|licen)',
      '(^| )((c ?c|b ?y|attribution|(creative ?)?commons) ?)+s ?a( ?b ?y)?( ?v)?( |$|licen)',
      'no[nt]?comm?e[cr]|(^| |attribution)(no|non|not) (for )?comm?e[cr]',
      'non?der+iv|(^| |attribution)(no|non) der+iv',
      'share ?alike|copy ?left',
      '(^| )([al] ?)?gpl ?v?( |$|licen)|(^| )(gnu|gfdl)( |$)|general public licen[cs]e',
      '(^| )mpl ?v?( |$|licen)|mozilla public|^(the )?lal( v)?( ?licen[cs]e)?$|free art licen|licen[cs]e art libre',
      '(^| )odbl ?v?( |$|licen)|open database licen|(cdla|licen[cs]e agreement) ?sharing',
      '(^| )editorial( |$|licen)',
      '(^| )(personal|private|educational|education|academic|research|(non|not|not for) ?profit) ?(use|only|purposes?|licen[cs]e)( |$)'
    ]))
) NOT VALID;

-- The URL as written. The domain also tests it after decoding, as a browser reads it.
ALTER TABLE assets ADD CONSTRAINT assets_license_url CHECK (
  lower(license_url COLLATE "C") !~ ALL (ARRAY[
    '(^|[^a-z0-9-])creativecommons\.org\.?(:[0-9]*)?\/+licenses\/+([^/?#]*[^a-z/?#])?(nc|nd|sa)([^a-z]|$)',
    '(^|[^a-z0-9-])gnu\.org\.?(:[0-9]*)?\/+(licenses|copyleft)([^a-z]|$)'
  ])
) NOT VALID;
