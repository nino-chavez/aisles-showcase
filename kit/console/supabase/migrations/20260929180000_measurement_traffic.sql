-- Synthetic release-suite traffic remains in the measurement tables but is distinguishable in reads.
alter table measurement.session_records
  add column traffic text not null default 'shopper'
  check (traffic in ('shopper', 'synthetic'));

alter table measurement.exposures
  add column traffic text not null default 'shopper'
  check (traffic in ('shopper', 'synthetic'));

alter table measurement.cart_links
  add column traffic text not null default 'shopper'
  check (traffic in ('shopper', 'synthetic'));
