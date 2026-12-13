-- Coupons: new "final_night" type — each room costs `value` MXN per night
-- (extras keep their price). The discount is computed per checkout, like 'final'.
alter table site.coupons drop constraint if exists coupons_discount_type_check;
alter table site.coupons add constraint coupons_discount_type_check
  check(discount_type in ('percent','fixed','final','final_night'));
