// Official Class Catalogue (doc "Data Classification supported tags" reference, 28/10/2026): screen name, class.* key, region and frameworks.
export interface ClassInfo { key: string; name: string; region: string; frameworks: string[] }
// .key name .region . frameworks (separated by comma; "-" = none)
const table = `
Age|class.age|Global|GDPR,HIPAA,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
Bank account number|class.bank_number|Global|PII,GDPR,HIPAA,GLBA,DPDPA,PIPEDA,LFPDPPP
Biometric data|class.biometric_data|Global|GDPR,HIPAA,PIPEDA
Card expiration date|class.card_expiration_date|Global|PCI DSS
Card PIN|class.card_pin|Global|PCI DSS
Card security code|class.card_security_code|Global|PCI DSS
Card track data|class.card_track_data|Global|PCI DSS,GDPR,HIPAA,GLBA
Compensation|class.compensation|Global|FCRA
Credit card number|class.credit_card|Global|PII,PCI DSS,GDPR,HIPAA,GLBA,FCRA,PIPEDA
Credit score|class.credit_score|Global|GLBA,FCRA
Criminal background|class.criminal_background|Global|GDPR,FCRA
Date of birth|class.date_of_birth|Global|PII,GDPR,HIPAA,GLBA,FCRA,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
Disability data|class.disability_data|Global|GDPR,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
Driver license|class.driver_license|Global|PII,GDPR,HIPAA,GLBA,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
Email address|class.email_address|Global|PII,GDPR,HIPAA,GLBA,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
Employment status|class.employment_status|Global|FCRA
Ethnicity|class.ethnicity|Global|GDPR,PIPEDA
Gender|class.gender|Global|GDPR,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
Genetic data|class.genetic_data|Global|GDPR,PIPEDA
Geographic coordinates|class.geo_coordinates|Global|PII,GDPR,HIPAA,GLBA,FCRA,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
Health data|class.health_data|Global|GDPR,PIPEDA
Health plan beneficiary number|class.health_plan_beneficiary_number|Global|GDPR,HIPAA
International Bank Account Number|class.iban_code|Global|GDPR,HIPAA,GLBA
International Mobile Equipment Identity|class.imei|Global|GDPR,HIPAA
IP address|class.ip_address|Global|GDPR,HIPAA,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
License plate|class.license_plate|Global|GDPR,HIPAA
Location|class.location|Global|PII,GDPR,HIPAA,GLBA,FCRA,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
MAC address|class.mac_address|Global|GDPR,HIPAA
Marital status|class.marital_status|Global|GDPR
Medical date|class.medical_date|Global|HIPAA
Medical device identifier|class.medical_device_id|Global|HIPAA
Medical license|class.medical_license|Global|HIPAA
Medical record number|class.medical_record_number|Global|GDPR,HIPAA
Name of a person|class.name|Global|PII,GDPR,HIPAA,GLBA,FCRA,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
Passport|class.passport|Global|PII,GDPR,HIPAA,GLBA,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
Phone number|class.phone_number|Global|PII,GDPR,HIPAA,GLBA,FCRA,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
Political opinion|class.political_opinion|Global|GDPR,PIPEDA
Religious belief|class.religious_belief|Global|GDPR,PIPEDA
Residency status|class.residency_status|Global|GDPR,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
Software security secret|class.secret|Global|-
Sexual data|class.sexual_data|Global|GDPR,PIPEDA
Sexual orientation|class.sexual_orientation|Global|GDPR,PIPEDA
Street address|class.street_address|Global|PII,GDPR,HIPAA,GLBA,FCRA,DPDPA,PIPEDA,LFPDPPP,FADP,PPL,PDPL
SWIFT code|class.swift_code|Global|-
Trade union membership|class.trade_union_membership|Global|GDPR,PIPEDA
URL|class.url|Global|HIPAA
Vehicle Identification Number|class.vin|Global|GDPR,HIPAA
US bank account number|class.us_bank_number|All regions|HIPAA,GLBA
US driver license|class.us_driver_license|All regions|PII,GDPR,HIPAA,GLBA
US Individual Taxpayer Identification Number|class.us_itin|All regions|PII,GDPR,HIPAA,GLBA,FCRA
US passport|class.us_passport|All regions|PII,GDPR,HIPAA,GLBA
US Social Security Number|class.us_ssn|All regions|PII,GDPR,HIPAA,GLBA,FCRA
Australian Medicare card number|class.au_medicare|AU|PII
Australian Tax File Number|class.au_tfn|AU|PII
Brazilian corporate taxpayer ID|class.br_cnpj|BR|-
Brazilian national health card number|class.br_cns|BR|PII
Brazilian individual taxpayer ID|class.br_cpf|BR|PII
Brazilian PIS/PASEP/NIS number|class.br_pis|BR|PII
Brazilian national ID|class.br_rg|BR|PII
Brazilian voter registration number|class.br_titulo_eleitor|BR|PII
Canadian provincial health card number|class.ca_health_number|CA|PII,PIPEDA
Canadian Permanent Resident Card number|class.ca_pr_card|CA|PII,PIPEDA
Canadian Social Insurance Number|class.ca_social_insurance_number|CA|PII,PIPEDA
Chinese Resident Identity Card number|class.cn_resident_id|CN (Azure East Asia and Southeast Asia)|PII
Danish personal identification number|class.dk_cpr|Europe|PII,GDPR
French national ID card number|class.fr_id_card|Europe|PII,GDPR
French social security number|class.fr_nir|Europe|PII,GDPR
French tax identification number|class.fr_tax_id|Europe|PII,GDPR
German ID card number|class.de_id_card|Europe|PII,GDPR
German social insurance number|class.de_svnr|Europe|PII,GDPR
German tax ID|class.de_tax_id|Europe|PII,GDPR
Hong Kong Identity Card number|class.hk_id_card|Azure East Asia and Southeast Asia|PII
Indian Aadhaar number|class.in_aadhaar|IN|PII,DPDPA
Indian Employee State Insurance number|class.in_esic|IN|PII,DPDPA
Indian Permanent Account Number|class.in_pan|IN|PII,DPDPA
Indian Universal Account Number|class.in_uan|IN|PII,DPDPA
Indian Voter ID|class.in_voter_id|IN|PII,DPDPA
Israeli national ID number|class.il_teudat_zehut|Europe|PII,PPL
Italian fiscal code|class.it_codice_fiscale|Europe|PII,GDPR
Italian ID card number|class.it_id_card|Europe|PII,GDPR
Italian VAT number|class.it_partita_iva|Europe|-
Japanese Individual Number|class.jp_my_number|JP|PII
Japanese Basic Pension Number|class.jp_pension_number|JP|PII
Mexican CURP|class.mx_curp|MX|PII,LFPDPPP
Mexican Social Security Number|class.mx_nss|MX|PII,LFPDPPP
Mexican RFC taxpayer ID|class.mx_rfc|MX|PII,LFPDPPP
Mexican voter ID|class.mx_voter_id|MX|PII,LFPDPPP
Dutch citizen service number|class.nl_bsn|Europe|PII,GDPR
New Zealand Business Number|class.nz_business_number|AU|-
New Zealand Inland Revenue Department number|class.nz_ird|AU|PII
New Zealand National Health Index number|class.nz_nhi|AU|PII
Norwegian D-number|class.no_d_number|Europe|PII,GDPR
Norwegian national identity number|class.no_fodselsnummer|Europe|PII,GDPR
Singapore Foreign Identification Number|class.sg_fin|SG|PII
Singapore National Registration Identity Card number|class.sg_nric|SG|PII
Singapore Work Permit number|class.sg_work_permit_number|SG|PII
South African national identity number|class.za_id_number|Azure South Africa North|PII
South African tax reference number|class.za_tax_id|Azure South Africa North|PII
Korean Business Registration Number|class.kr_brn|KR|-
Korean foreigner registration number|class.kr_frn|KR|PII
Korean National Health Insurance card number|class.kr_health_insurance_number|KR|PII
Korean resident registration number|class.kr_rrn|KR|PII
Spanish business tax ID|class.es_business_tax_id|Europe|-
Spanish national identity number|class.es_dni|Europe|PII,GDPR
Spanish foreigner identity number|class.es_nie|Europe|PII,GDPR
Swedish personal identity number|class.se_personnummer|Europe|PII,GDPR
Swiss social security number|class.ch_ahv|Europe|PII,FADP
UAE Emirates ID|class.ae_emirates_id|UAE|PII,PDPL
UK National Health Service number|class.uk_nhs|Europe|PII,GDPR
UK National Insurance Number|class.uk_nino|Europe|PII,GDPR
UK bank sort code|class.uk_sort_code|Europe|-
UK Unique Taxpayer Reference|class.uk_utr|Europe|PII,GDPR`;
export const classCatalog: ClassInfo[] = table.trim().split(String.fromCharCode(10)).map(line => {
  const [name, key, region, frameworks] = line.split('|') as [string, string, string, string];
  return { key, name, region, frameworks: frameworks === '-' ? [] : frameworks.split(',') };
});
export const classByKey = new Map(classCatalog.map(c => [c.key, c]));
export const classKeyPattern = /^class\.[a-z][a-z0-9_]{0,63}$/;
export const isClassKey = (key: string): boolean => classByKey.has(key);
/** The following are active regions: global, "All regions" (EUA) and Brazil (the region of the installation). */
export const activeRegions = ['Global', 'All regions', 'BR'];
export const activeClassKeys = (regions: string[] = activeRegions): Set<string> => new Set(classCatalog.filter(c => regions.includes(c.region)).map(c => c.key));
export const frameworkList = [...new Set(classCatalog.flatMap(c => c.frameworks))].sort();
